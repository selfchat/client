import type { ComponentProps, ReactNode } from "react";
import { Button, Field, Select, Switch, cn } from "@selfchat/ui";
import { ChevronRight } from "@selfchat/ui/icons";

export const settingsStack = "flex flex-col [&>*+*]:mt-6 [&>[data-settings-heading]+*]:mt-3 [&>button]:self-start";
export const settingsHeading = "font-display text-[15px] font-semibold leading-snug text-fg";
export const settingsList = "border-t border-line";
export const settingsLine = "min-h-14 border-b border-line py-3 last:border-b-0";
export const settingsDetail = "mt-0.5 text-[12.5px] leading-relaxed text-muted";
export const settingsTitle = "font-display text-[24px] leading-tight font-semibold tracking-tight text-fg [overflow-wrap:anywhere]";

export function SettingsHeader({ title, description, children, action }: {
  title: ReactNode;
  description?: ReactNode;
  children?: ReactNode;
  action?: ReactNode;
}) {
  return (
    <header className="flex items-start gap-3">
      <div className="min-w-0 flex-1">
        <h2 className={settingsTitle}>{title}</h2>
        {description && <div className="mt-1.5 max-w-[60ch] text-[13.5px] leading-relaxed text-muted">{description}</div>}
        {children}
      </div>
      {action}
    </header>
  );
}

export function GroupHeading({ title, note }: { title: ReactNode; note?: ReactNode }) {
  return (
    <div data-settings-heading>
      <h3 className={settingsHeading}>{title}</h3>
      {note && <SettingsNote>{note}</SettingsNote>}
    </div>
  );
}

export function SettingsNote({ children, className }: { children: ReactNode; className?: string }) {
  return <p className={cn(settingsDetail, className)}>{children}</p>;
}

type Words = { title: ReactNode; detail?: ReactNode; picture?: ReactNode };

function RowWords({ title, detail, picture }: Words) {
  return (
    <div className="flex min-w-0 flex-1 basis-40 items-center gap-3">
      {picture}
      <div className="min-w-0 flex-1 [overflow-wrap:anywhere]">
        <div className="text-[13.5px] font-medium text-fg">{title}</div>
        {detail != null && <div className={settingsDetail}>{detail}</div>}
      </div>
    </div>
  );
}

/** Keep related controls together if they need a second line. */
export function Row({ as: Tag = "div", children, className, ...words }: Words & {
  as?: "div" | "label" | "li";
  children?: ReactNode;
  className?: string;
}) {
  return (
    <Tag className={cn(settingsLine, "flex flex-wrap items-center gap-x-4 gap-y-2", className)}>
      <RowWords {...words} />
      {children != null && (
        <div className="ml-auto flex max-w-full flex-wrap items-center justify-end gap-2 [&>[role=combobox]]:w-48 [&>[role=combobox]]:max-w-full">
          {children}
        </div>
      )}
    </Tag>
  );
}

export function SwitchRow({ title, detail, ...props }: Omit<ComponentProps<typeof Switch>, "label"> & { title: string; detail?: ReactNode }) {
  return (
    <Row as="label" title={title} detail={detail}>
      <Switch label={title} {...props} />
    </Row>
  );
}

export function SelectRow<T extends string | number>({ title, detail, ...props }: Omit<ComponentProps<typeof Select<T>>, "label"> & { title: string; detail?: ReactNode }) {
  return (
    <Row title={title} detail={detail}>
      <Select label={title} {...props} />
    </Row>
  );
}

export function ActionRow({ title, detail, children, ...props }: Pick<Words, "title" | "detail"> & Omit<ComponentProps<typeof Button>, "title">) {
  return (
    <Row title={title} detail={detail}>
      <Button size="sm" {...props}>{children}</Button>
    </Row>
  );
}

export function LinkRow({ icon, title, detail, value, onClick, ...props }: Pick<Words, "title" | "detail"> & {
  icon?: ReactNode;
  value?: string;
  onClick: () => void;
  "aria-label"?: string;
  "aria-expanded"?: boolean;
  disabled?: boolean;
}) {
  return (
    <button type="button" onClick={onClick} {...props}
      className={cn(settingsLine, "group flex w-full items-center gap-3 text-left enabled:hover:bg-hover disabled:opacity-50")}>
      <RowWords title={title} detail={detail} picture={icon && <span className="shrink-0 text-muted">{icon}</span>} />
      {value && <span className="text-[12.5px] text-muted">{value}</span>}
      {!props.disabled && <ChevronRight className="size-4 shrink-0 text-faint group-aria-expanded:rotate-90 group-hover:text-fg" />}
    </button>
  );
}

export function SettingsField({ className, ...props }: ComponentProps<typeof Field>) {
  return <Field {...props} className={cn("[&>span:first-child]:text-[13.5px] [&>span:first-child]:text-fg [&>span:not(:first-child)]:text-[12.5px]", className)} />;
}

export function SettingsPreview({ children }: { children: ReactNode }) {
  return <div className="overflow-hidden rounded-2xl border border-line bg-surface">{children}</div>;
}

export function SettingsEmpty({ icon, title, detail, children }: Words & { icon?: ReactNode; children?: ReactNode }) {
  return (
    <div className="flex flex-col items-center border-t border-line px-4 py-6 text-center">
      {icon && <span className="mb-2 text-muted [&>svg]:size-6">{icon}</span>}
      <h4 className="text-[13.5px] font-medium">{title}</h4>
      {detail && <SettingsNote className="max-w-[44ch]">{detail}</SettingsNote>}
      {children}
    </div>
  );
}
