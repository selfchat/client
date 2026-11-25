//! When a backup is due, and which old ones to delete. Rules only: the
//! time and time zone are passed in.

use chrono::{DateTime, Datelike, Duration, NaiveDate, TimeZone};
use serde::{Deserialize, Serialize};

const MINUTE_MS: i64 = 60 * 1000;
const HOUR_MS: i64 = 60 * MINUTE_MS;
const DAY_MS: i64 = 24 * HOUR_MS;
/// How many backups are kept in storage you add, until you choose.
pub const DEFAULT_KEEP: u32 = 7;
/// The most you can keep.
const MAX_KEEP: u32 = 365;
/// When "Every day" and "Every week" back up, until you choose: 03:00.
pub const DEFAULT_MINUTE: u32 = 3 * 60;
/// A backup dated further ahead than this came from a device with a wrong
/// clock, and doesn't count.
const FUTURE_MS: i64 = HOUR_MS;

/// When to back up to one backup storage. Times of day are this computer's.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(tag = "every", rename_all = "camelCase")]
pub enum BackupSchedule {
    /// Every `hours` hours.
    Hours { hours: u32 },
    /// Every day at `minute` (minutes after midnight).
    Day { minute: u32 },
    /// Every week on `weekday` (0 Monday to 6 Sunday) at `minute`.
    Week { weekday: u32, minute: u32 },
    /// "Keep in sync": soon after something changes, at most once every
    /// `minutes`.
    Sync { minutes: u32 },
    /// "Only when I ask": Back up now only.
    Manual,
}

impl Default for BackupSchedule {
    fn default() -> Self {
        Self::Day { minute: DEFAULT_MINUTE }
    }
}

impl BackupSchedule {
    /// With every number inside what the app offers.
    pub fn normalized(self) -> Self {
        let minute = |m: u32| m.min(24 * 60 - 1);
        match self {
            Self::Hours { hours } => Self::Hours { hours: hours.clamp(1, 24) },
            Self::Day { minute: m } => Self::Day { minute: minute(m) },
            Self::Week { weekday, minute: m } => Self::Week { weekday: weekday.min(6), minute: minute(m) },
            Self::Sync { minutes } => Self::Sync { minutes: minutes.clamp(15, 24 * 60) },
            Self::Manual => Self::Manual,
        }
    }
}

pub(crate) fn clamp_keep(keep: u32) -> u32 {
    keep.clamp(1, MAX_KEEP)
}

/// Whether a backup is due at `now`, given the newest one in the storage and,
/// for "Keep in sync", when something last changed here. One that was missed
/// while the computer was off or asleep is due once, however many times were
/// missed: after it, the newest backup is later than every missed time.
pub(crate) fn due<Tz: TimeZone>(schedule: &BackupSchedule, now: i64, newest: Option<i64>, changed: Option<i64>, tz: &Tz) -> bool {
    if *schedule == BackupSchedule::Manual {
        return false;
    }
    // Never backed up there: right away.
    let Some(newest) = newest.filter(|t| *t <= now + FUTURE_MS) else { return true };
    match *schedule {
        BackupSchedule::Hours { hours } => now - newest >= i64::from(hours) * HOUR_MS,
        BackupSchedule::Day { minute } => last_daily(now, minute, tz).is_some_and(|slot| newest < slot),
        BackupSchedule::Week { weekday, minute } => last_weekly(now, weekday, minute, tz).is_some_and(|slot| newest < slot),
        BackupSchedule::Sync { minutes } => {
            changed.is_some_and(|c| c > newest) && now - newest >= i64::from(minutes) * MINUTE_MS
        }
        BackupSchedule::Manual => false,
    }
}

fn local_date<Tz: TimeZone>(at: i64, tz: &Tz) -> Option<NaiveDate> {
    DateTime::from_timestamp_millis(at).map(|t| t.with_timezone(tz).date_naive())
}

/// When `minute` of `date` is, in this time zone. A time the clocks skip over
/// counts an hour later; one that happens twice, the first time.
fn at_local<Tz: TimeZone>(date: NaiveDate, minute: u32, tz: &Tz) -> Option<i64> {
    let naive = date.and_hms_opt(minute / 60, minute % 60, 0)?;
    tz.from_local_datetime(&naive)
        .earliest()
        .or_else(|| tz.from_local_datetime(&(naive + Duration::hours(1))).earliest())
        .map(|t| t.timestamp_millis())
}

/// The latest daily time at or before `now`.
fn last_daily<Tz: TimeZone>(now: i64, minute: u32, tz: &Tz) -> Option<i64> {
    let today = local_date(now, tz)?;
    (0..3).filter_map(|back| at_local(today.checked_sub_days(chrono::Days::new(back))?, minute, tz)).find(|slot| *slot <= now)
}

/// The latest weekly time at or before `now`.
fn last_weekly<Tz: TimeZone>(now: i64, weekday: u32, minute: u32, tz: &Tz) -> Option<i64> {
    let today = local_date(now, tz)?;
    (0..15)
        .filter_map(|back| today.checked_sub_days(chrono::Days::new(back)))
        .filter(|date| date.weekday().num_days_from_monday() == weekday)
        .filter_map(|date| at_local(date, minute, tz))
        .find(|slot| *slot <= now)
}

/// Which backups to delete, as positions in `times` (when each was made).
///
/// Scheduled and "Only when I ask": the newest `keep` stay. "Keep in sync":
/// every one from the newest 24 hours stays, and before that the newest of
/// each day, for `keep` days.
pub(crate) fn expired<Tz: TimeZone>(times: &[i64], schedule: &BackupSchedule, keep: u32, tz: &Tz) -> Vec<usize> {
    let keep = clamp_keep(keep) as usize;
    let mut newest_first: Vec<usize> = (0..times.len()).collect();
    newest_first.sort_by_key(|i| std::cmp::Reverse(times[*i]));
    if !matches!(schedule, BackupSchedule::Sync { .. }) {
        return newest_first.into_iter().skip(keep).collect();
    }
    let Some(newest) = newest_first.first().map(|i| times[*i]) else { return Vec::new() };
    let mut days: Vec<Option<NaiveDate>> = Vec::new();
    newest_first
        .into_iter()
        .filter(|i| {
            if times[*i] > newest - DAY_MS {
                return false;
            }
            let day = local_date(times[*i], tz);
            // Not the newest of its day, or a day too far back.
            if days.contains(&day) || days.len() >= keep {
                return true;
            }
            days.push(day);
            false
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use chrono::{FixedOffset, Utc};

    fn at(text: &str) -> i64 {
        DateTime::parse_from_rfc3339(text).unwrap().timestamp_millis()
    }

    #[test]
    fn a_new_storage_is_backed_up_right_away_unless_you_only_ask() {
        let now = at("2026-11-25T10:00:00Z");
        for s in [
            BackupSchedule::Hours { hours: 1 },
            BackupSchedule::Day { minute: 180 },
            BackupSchedule::Week { weekday: 0, minute: 180 },
            BackupSchedule::Sync { minutes: 15 },
        ] {
            assert!(due(&s, now, None, None, &Utc), "{s:?}");
        }
        assert!(!due(&BackupSchedule::Manual, now, None, None, &Utc));
        assert!(!due(&BackupSchedule::Manual, now, Some(0), Some(now), &Utc));
    }

    #[test]
    fn every_few_hours_counts_from_the_newest_backup() {
        let last = at("2026-11-25T10:00:00Z");
        let six = BackupSchedule::Hours { hours: 6 };
        assert!(!due(&six, last + 6 * HOUR_MS - 1, Some(last), None, &Utc));
        assert!(due(&six, last + 6 * HOUR_MS, Some(last), None, &Utc));
        // A backup dated far ahead (a wrong clock elsewhere) doesn't stop them.
        assert!(due(&six, last, Some(last + 2 * DAY_MS), None, &Utc));
    }

    #[test]
    fn daily_is_due_once_after_its_time_however_long_the_computer_was_off() {
        let tz = FixedOffset::east_opt(2 * 3600).unwrap();
        let daily = BackupSchedule::Day { minute: 18 * 60 + 30 };
        // Backed up on time on Monday (18:30 local is 16:30 UTC).
        let last = at("2026-11-23T16:30:05Z");
        assert!(!due(&daily, at("2026-11-24T16:29:59Z"), Some(last), None, &tz));
        assert!(due(&daily, at("2026-11-24T16:30:00Z"), Some(last), None, &tz));
        // Off until Friday morning: due once...
        let friday = at("2026-11-27T06:00:00Z");
        assert!(due(&daily, friday, Some(last), None, &tz));
        // ...and not again until Friday's own time.
        assert!(!due(&daily, friday + MINUTE_MS, Some(friday), None, &tz));
        assert!(due(&daily, at("2026-11-27T16:30:00Z"), Some(friday), None, &tz));
    }

    #[test]
    fn weekly_waits_for_its_day_and_time() {
        // 2026-11-25 is a Wednesday (weekday 2).
        let weekly = BackupSchedule::Week { weekday: 2, minute: 12 * 60 };
        let last = at("2026-11-18T12:00:10Z");
        assert!(!due(&weekly, at("2026-11-25T11:59:00Z"), Some(last), None, &Utc));
        assert!(due(&weekly, at("2026-11-25T12:00:00Z"), Some(last), None, &Utc));
        // Weeks missed: once.
        let later = at("2026-12-20T09:00:00Z");
        assert!(due(&weekly, later, Some(last), None, &Utc));
        assert!(!due(&weekly, later + HOUR_MS, Some(later), None, &Utc));
    }

    #[test]
    fn keep_in_sync_needs_a_change_and_waits_between_backups() {
        let sync = BackupSchedule::Sync { minutes: 15 };
        let last = at("2026-11-25T10:00:00Z");
        let much_later = last + DAY_MS;
        assert!(!due(&sync, much_later, Some(last), None, &Utc), "nothing changed");
        assert!(!due(&sync, much_later, Some(last), Some(last - 1), &Utc), "that change is in it already");
        let changed = Some(last + MINUTE_MS);
        assert!(!due(&sync, last + 14 * MINUTE_MS, Some(last), changed, &Utc), "too soon");
        assert!(due(&sync, last + 15 * MINUTE_MS, Some(last), changed, &Utc));
    }

    #[test]
    fn a_time_the_clocks_skip_still_backs_up() {
        // A time zone that jumps from 02:00 to 03:00 on one day.
        #[derive(Clone, Copy, Debug)]
        struct Jump;
        impl TimeZone for Jump {
            type Offset = FixedOffset;
            fn from_offset(_: &FixedOffset) -> Self {
                Jump
            }
            fn offset_from_local_date(&self, _: &NaiveDate) -> chrono::MappedLocalTime<FixedOffset> {
                chrono::MappedLocalTime::Single(FixedOffset::east_opt(0).unwrap())
            }
            fn offset_from_local_datetime(&self, l: &chrono::NaiveDateTime) -> chrono::MappedLocalTime<FixedOffset> {
                if chrono::Timelike::hour(l) == 2 {
                    chrono::MappedLocalTime::None
                } else {
                    chrono::MappedLocalTime::Single(FixedOffset::east_opt(0).unwrap())
                }
            }
            fn offset_from_utc_date(&self, _: &NaiveDate) -> FixedOffset {
                FixedOffset::east_opt(0).unwrap()
            }
            fn offset_from_utc_datetime(&self, _: &chrono::NaiveDateTime) -> FixedOffset {
                FixedOffset::east_opt(0).unwrap()
            }
        }
        let date = NaiveDate::from_ymd_opt(2026, 3, 29).unwrap();
        assert_eq!(at_local(date, 150, &Jump), Some(at("2026-03-29T03:30:00Z")));
    }

    #[test]
    fn keeps_the_newest_few() {
        let times: Vec<i64> = [3, 9, 1, 7, 5].iter().map(|d| d * DAY_MS).collect();
        let daily = BackupSchedule::Day { minute: 0 };
        let mut gone: Vec<i64> = expired(&times, &daily, 3, &Utc).into_iter().map(|i| times[i] / DAY_MS).collect();
        gone.sort();
        assert_eq!(gone, vec![1, 3]);
        assert!(expired(&times, &daily, 7, &Utc).is_empty());
        // At least one is always kept.
        assert_eq!(expired(&times, &BackupSchedule::Manual, 0, &Utc).len(), 4);
        assert!(expired(&[], &daily, 7, &Utc).is_empty());
    }

    #[test]
    fn keep_in_sync_keeps_the_last_day_then_one_a_day() {
        let sync = BackupSchedule::Sync { minutes: 60 };
        let times = [
            // The newest 24 hours: all kept.
            "2026-11-25T12:00:00Z",
            "2026-11-25T11:00:00Z",
            "2026-11-24T13:00:00Z",
            // The 24th, before that: its newest is kept.
            "2026-11-24T11:00:00Z",
            "2026-11-24T09:00:00Z",
            // The 23rd and 22nd.
            "2026-11-23T23:00:00Z",
            "2026-11-23T01:00:00Z",
            "2026-11-22T10:00:00Z",
        ]
        .map(at);
        assert_eq!(expired(&times, &sync, 7, &Utc), vec![4, 6]);
        // Only two days kept beyond the last 24 hours.
        assert_eq!(expired(&times, &sync, 2, &Utc), vec![4, 6, 7]);
    }

    #[test]
    fn numbers_stay_inside_what_the_app_offers() {
        assert_eq!(BackupSchedule::Hours { hours: 0 }.normalized(), BackupSchedule::Hours { hours: 1 });
        assert_eq!(BackupSchedule::Sync { minutes: 1 }.normalized(), BackupSchedule::Sync { minutes: 15 });
        assert_eq!(
            BackupSchedule::Week { weekday: 9, minute: 5000 }.normalized(),
            BackupSchedule::Week { weekday: 6, minute: 1439 }
        );
        let json = serde_json::to_string(&BackupSchedule::Sync { minutes: 15 }).unwrap();
        assert_eq!(json, r#"{"every":"sync","minutes":15}"#);
    }
}
