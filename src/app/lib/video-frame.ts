/**
 * A video frame's bytes, as the call carries them (selfchat-proto
 * `call::VideoFrame`): a kind byte (4), the track (0 camera, 1 screen),
 * flags (1: keyframe), a 4-byte sequence number, the capture time in
 * microseconds (8 bytes), width and height (2 bytes each), the codec
 * string's length (1 byte), the codec string, then the encoded frame.
 * Numbers are big-endian. Frames from the call come with the sender's
 * identity in front: one length byte, then the identity.
 */

export type VideoTrackName = "camera" | "screen";

export type VideoFrameHeader = {
  track: VideoTrackName;
  keyframe: boolean;
  seq: number;
  /** Capture time in microseconds, on the sender's clock. */
  timestampUs: number;
  width: number;
  height: number;
  /** The WebCodecs codec string, like `avc1.42e01f` or `vp8`. */
  codec: string;
};

const KIND = 4;
const HEADER = 20;
export const MAX_VIDEO_FRAME = 4 * 1024 * 1024;
const MAX_CODEC = 64;

const validCodec = (c: string) => c.length > 0 && c.length <= MAX_CODEC && /^[A-Za-z0-9.-]+$/.test(c);

/** The header and the frame, ready for the call. `null` if they can't be sent. */
export function encodeVideoFrame(h: VideoFrameHeader, data: Uint8Array): Uint8Array | null {
  if (!validCodec(h.codec) || data.length === 0 || data.length > MAX_VIDEO_FRAME) return null;
  const out = new Uint8Array(HEADER + h.codec.length + data.length);
  const v = new DataView(out.buffer);
  out[0] = KIND;
  out[1] = h.track === "camera" ? 0 : 1;
  out[2] = h.keyframe ? 1 : 0;
  v.setUint32(3, h.seq >>> 0);
  v.setBigUint64(7, BigInt(Math.max(0, Math.round(h.timestampUs))));
  v.setUint16(15, h.width);
  v.setUint16(17, h.height);
  out[19] = h.codec.length;
  for (let i = 0; i < h.codec.length; i++) out[HEADER + i] = h.codec.charCodeAt(i);
  out.set(data, HEADER + h.codec.length);
  return out;
}

/** A frame from the call: who sent it, its header and its bytes. `null` for anything else. */
export function decodeVideoMessage(bytes: Uint8Array): (VideoFrameHeader & { identity: string; data: Uint8Array }) | null {
  const idLen = bytes[0];
  if (idLen === undefined || bytes.length < 1 + idLen + HEADER) return null;
  const identity = new TextDecoder().decode(bytes.subarray(1, 1 + idLen));
  const f = bytes.subarray(1 + idLen);
  const v = new DataView(f.buffer, f.byteOffset, f.byteLength);
  if (f[0] !== KIND || (f[1] !== 0 && f[1] !== 1)) return null;
  const codecEnd = HEADER + f[19]!;
  if (f.length <= codecEnd) return null;
  const codec = String.fromCharCode(...f.subarray(HEADER, codecEnd));
  if (!validCodec(codec)) return null;
  const data = f.subarray(codecEnd);
  if (data.length > MAX_VIDEO_FRAME) return null;
  return {
    identity,
    track: f[1] === 0 ? "camera" : "screen",
    keyframe: (f[2]! & 1) !== 0,
    seq: v.getUint32(3),
    timestampUs: Number(v.getBigUint64(7)),
    width: v.getUint16(15),
    height: v.getUint16(17),
    codec,
    data,
  };
}

/** A frame as it comes from the call: the sender's identity, then the frame. */
export function withSender(identity: string, frame: Uint8Array): Uint8Array {
  const id = new TextEncoder().encode(identity).subarray(0, 255);
  const out = new Uint8Array(1 + id.length + frame.length);
  out[0] = id.length;
  out.set(id, 1);
  out.set(frame, 1 + id.length);
  return out;
}

/** How many bits a second to send, for a size and frame rate: about 0.1 bit per pixel per frame, within sensible bounds. */
export function videoBitrate(width: number, height: number, fps: number, screen = false): number {
  const perPixel = screen ? 0.15 : 0.1;
  return Math.round(Math.min(4_000_000, Math.max(250_000, width * height * fps * perPixel)));
}
