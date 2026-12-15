/**
 * selfchat's icons: one set for the whole app, drawn to the brand's rules
 * (brand/design-system/brand-book.md › Iconography): a 24 px grid, a
 * 1.75 px stroke in currentColor, round caps and joins, no fills, about
 * 3 px clear at the edges. Names match the icons they replaced, so they
 * take the same props (className, size, color, strokeWidth, aria-label).
 * How to draw a new one: .claude/skills/ui-design/SKILL.md › Icons.
 *
 * This file is the source: draw a new icon here, then run `pnpm icons` to
 * see it on the contact sheet (brand/icons/sheet.html, both themes, 24
 * and 16 px) and add its SVG to the brand kit.
 */
import { forwardRef, type SVGProps } from "react";
import { cn } from "./cn";

export type IconProps = Omit<SVGProps<SVGSVGElement>, "ref" | "children" | "dangerouslySetInnerHTML"> & {
  /** Width and height; a class like `size-4` wins over it. */
  size?: number | string;
  strokeWidth?: number | string;
  color?: string;
};

export type Icon = ReturnType<typeof icon>;

function icon(name: string, body: string) {
  const C = forwardRef<SVGSVGElement, IconProps>(({ size = 24, strokeWidth = 1.75, color = "currentColor", className, ...rest }, ref) => (
    <svg
      ref={ref}
      xmlns="http://www.w3.org/2000/svg"
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke={color}
      strokeWidth={strokeWidth}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden={rest["aria-label"] ? undefined : true}
      className={cn("sc-icon shrink-0", className)}
      {...rest}
      // Fixed drawings from this file, never anything from outside.
      // nosemgrep: typescript.react.security.audit.react-dangerouslysetinnerhtml.react-dangerouslysetinnerhtml -- `body` is one of the fixed icon drawings in this file, never anything someone sent.
      dangerouslySetInnerHTML={{ __html: body }}
    />
  ));
  C.displayName = name;
  return C;
}

export const AlertCircle = icon("AlertCircle", `<circle cx="12" cy="12" r="9"/><path d="M12 7.5v5.5"/><path d="M12 16.3h.01" stroke-width="2.25"/>`);
export const CircleAlert = icon("CircleAlert", `<circle cx="12" cy="12" r="9"/><path d="M12 7.5v5.5"/><path d="M12 16.3h.01" stroke-width="2.25"/>`);
export const Info = icon("Info", `<circle cx="12" cy="12" r="9"/><path d="M12 11v5.5"/><path d="M12 7.7h.01" stroke-width="2.25"/>`);
export const AlertTriangle = icon("AlertTriangle", `<path d="M10.3 4.3 2.9 17.2a2 2 0 0 0 1.7 3h14.8a2 2 0 0 0 1.7-3L13.7 4.3a2 2 0 0 0-3.4 0z"/><path d="M12 9.5v4"/><path d="M12 16.8h.01" stroke-width="2.25"/>`);
export const TriangleAlert = icon("TriangleAlert", `<path d="M10.3 4.3 2.9 17.2a2 2 0 0 0 1.7 3h14.8a2 2 0 0 0 1.7-3L13.7 4.3a2 2 0 0 0-3.4 0z"/><path d="M12 9.5v4"/><path d="M12 16.8h.01" stroke-width="2.25"/>`);
export const Ban = icon("Ban", `<circle cx="12" cy="12" r="9"/><path d="m5.6 5.6 12.8 12.8"/>`);
export const Flag = icon("Flag", `<path d="M5 21V4"/><path d="M5 4h12.5l-2.5 4.5 2.5 4.5H5"/>`);
export const Check = icon("Check", `<path d="m5 12.5 4.5 4.5L19 7.5"/>`);
export const CheckIcon = icon("CheckIcon", `<path d="m5 12.5 4.5 4.5L19 7.5"/>`);
export const CheckCheck = icon("CheckCheck", `<path d="m2.5 12.5 4 4L15 8"/><path d="m11.5 15.5 1 1L21 8"/>`);
export const Loader2 = icon("Loader2", `<path d="M21 12a9 9 0 1 1-6.2-8.56"/>`);
export const Clock = icon("Clock", `<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3.2 2"/>`);
export const Star = icon("Star", `<path d="M12.00 2.90 L14.41 9.08 L21.04 9.46 L15.90 13.67 L17.58 20.09 L12.00 16.50 L6.42 20.09 L8.10 13.67 L2.96 9.46 L9.59 9.08z"/>`);
// The emoji panel's sections.
export const Heart = icon("Heart", `<path d="M12 20s-8-4.7-8-10.2A4.5 4.5 0 0 1 12 7.2a4.5 4.5 0 0 1 8 2.6C20 15.3 12 20 12 20z"/>`);
export const Leaf = icon("Leaf", `<path d="M5 19c0-8.5 5-13.5 14-14 0 9-5 14-14 14z"/><path d="M5 19l8.5-8.5"/>`);
export const Coffee = icon("Coffee", `<path d="M4.5 9.5h11V15a4 4 0 0 1-4 4h-3a4 4 0 0 1-4-4z"/><path d="M15.5 11h1.5a2.5 2.5 0 0 1 0 5h-1.5"/><path d="M8.5 3.5v3M12 3.5v3"/>`);
export const Trophy = icon("Trophy", `<path d="M8 4h8v6a4 4 0 0 1-8 0z"/><path d="M8 6H5.5A2.5 2.5 0 0 0 8 10M16 6h2.5A2.5 2.5 0 0 1 16 10"/><path d="M12 14v4M8.5 20h7"/>`);
export const Car = icon("Car", `<path d="M4 16.5v-4l2-5A2 2 0 0 1 7.9 6h8.2a2 2 0 0 1 1.9 1.5l2 5v4a1.5 1.5 0 0 1-1.5 1.5h-13A1.5 1.5 0 0 1 4 16.5z"/><path d="M4 12.5h16"/><path d="M7.5 15h.01M16.5 15h.01" stroke-width="2.5"/>`);
export const Lightbulb = icon("Lightbulb", `<path d="M9.5 18h5M10.5 21h3"/><path d="M12 3a6 6 0 0 0-3.6 10.8c.7.6 1.1 1.3 1.1 2.2h5c0-.9.4-1.6 1.1-2.2A6 6 0 0 0 12 3z"/>`);
export const Crown = icon("Crown", `<path d="M4 8.5 7.5 13 12 5.5 16.5 13 20 8.5 18.6 18H5.4z"/><path d="M6 21h12"/>`);
export const ArrowRight = icon("ArrowRight", `<path d="M5 12h14M13 6l6 6-6 6"/>`);
export const ArrowLeft = icon("ArrowLeft", `<path d="M19 12H5M11 6l-6 6 6 6"/>`);
export const ArrowUp = icon("ArrowUp", `<path d="M12 19V5M6 11l6-6 6 6"/>`);
export const ArrowDown = icon("ArrowDown", `<path d="M12 5v14M6 13l6 6 6-6"/>`);
export const ChevronDown = icon("ChevronDown", `<path d="m6 9 6 6 6-6"/>`);
export const ChevronRight = icon("ChevronRight", `<path d="m9 6 6 6-6 6"/>`);
export const ChevronUp = icon("ChevronUp", `<path d="m6 15 6-6 6 6"/>`);
export const ChevronLeft = icon("ChevronLeft", `<path d="m15 6-6 6 6 6"/>`);
export const CornerUpLeft = icon("CornerUpLeft", `<path d="M9 14 4 9l5-5"/><path d="M4 9h10.5a5.5 5.5 0 0 1 0 11H11"/>`);
export const Forward = icon("Forward", `<path d="m15 14 5-5-5-5"/><path d="M20 9H9.5a5.5 5.5 0 0 0 0 11H13"/>`);
export const Link2 = icon("Link2", `<path d="M9 17H7.5a5 5 0 0 1 0-10H9M15 7h1.5a5 5 0 0 1 0 10H15M8.5 12h7"/>`);
export const Link = icon("Link", `<path d="M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1"/><path d="M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1"/>`);
export const ExternalLink = icon("ExternalLink", `<path d="M13.5 4H20v6.5M20 4l-8.5 8.5"/><path d="M18 14v3.5a2.5 2.5 0 0 1-2.5 2.5h-9A2.5 2.5 0 0 1 4 17.5v-9A2.5 2.5 0 0 1 6.5 6H10"/>`);
export const RefreshCw = icon("RefreshCw", `<path d="M20 11A8 8 0 0 0 6.2 6.2L4 8.5"/><path d="M4 4v4.5h4.5"/><path d="M4 13a8 8 0 0 0 13.8 4.8L20 15.5"/><path d="M20 20v-4.5h-4.5"/>`);
export const RotateCw = icon("RotateCw", `<path d="M20 12a8 8 0 1 1-2.3-5.7L20 8.5"/><path d="M20 4v4.5h-4.5"/>`);
export const Download = icon("Download", `<path d="M12 4v11M7 10l5 5 5-5M5 20h14"/>`);
export const Upload = icon("Upload", `<path d="M12 15V4M7 9l5-5 5 5M5 20h14"/>`);
export const LogOut = icon("LogOut", `<path d="M10 4H6.5A2.5 2.5 0 0 0 4 6.5v11A2.5 2.5 0 0 0 6.5 20H10"/><path d="m15 16 4-4-4-4M19 12H9.5"/>`);
export const LogIn = icon("LogIn", `<path d="M14 4h3.5A2.5 2.5 0 0 1 20 6.5v11a2.5 2.5 0 0 1-2.5 2.5H14"/><path d="m9 16 4-4-4-4M13 12H3.5"/>`);
export const Maximize = icon("Maximize", `<path d="M4 9V6.5A2.5 2.5 0 0 1 6.5 4H9M15 4h2.5A2.5 2.5 0 0 1 20 6.5V9M20 15v2.5a2.5 2.5 0 0 1-2.5 2.5H15M9 20H6.5A2.5 2.5 0 0 1 4 17.5V15"/>`);
export const Minimize = icon("Minimize", `<path d="M9 4v2.5A2.5 2.5 0 0 1 6.5 9H4M20 9h-2.5A2.5 2.5 0 0 1 15 6.5V4M15 20v-2.5a2.5 2.5 0 0 1 2.5-2.5H20M4 15h2.5A2.5 2.5 0 0 1 9 17.5V20"/>`);
export const Maximize2 = icon("Maximize2", `<path d="M14 4h6v6M10 20H4v-6M20 4l-6.5 6.5M4 20l6.5-6.5"/>`);
export const Plus = icon("Plus", `<path d="M12 5v14M5 12h14"/>`);
export const Minus = icon("Minus", `<path d="M5 12h14"/>`);
export const X = icon("X", `<path d="M6 6l12 12M18 6 6 18"/>`);
export const Square = icon("Square", `<rect x="4.5" y="4.5" width="15" height="15" rx="2.5"/>`);
export const Play = icon("Play", `<path d="M7 5.1v13.8a1.1 1.1 0 0 0 1.7.9l11-6.9a1.1 1.1 0 0 0 0-1.8l-11-6.9A1.1 1.1 0 0 0 7 5.1z"/>`);
export const MoreHorizontal = icon("MoreHorizontal", `<path d="M5 12h.01M12 12h.01M19 12h.01" stroke-width="3"/>`);
export const MoreVertical = icon("MoreVertical", `<path d="M12 5v.01M12 12v.01M12 19v.01" stroke-width="3"/>`);
export const GripVertical = icon("GripVertical", `<path d="M9 6v.01M15 6v.01M9 12v.01M15 12v.01M9 18v.01M15 18v.01" stroke-width="2.5"/>`);
export const Hash = icon("Hash", `<path d="M5 9h15M4 15h15M10 3.5 8 20.5M16 3.5l-2 17"/>`);
export const AtSign = icon("AtSign", `<circle cx="12" cy="12" r="4"/><path d="M16 8v5a2.5 2.5 0 0 0 5 0v-1a9 9 0 1 0-3.5 7.1"/>`);
export const MessageCircle = icon("MessageCircle", `<path d="M4 20V9.5A5.5 5.5 0 0 1 9.5 4h5A5.5 5.5 0 0 1 20 9.5v1A5.5 5.5 0 0 1 14.5 16H8z"/>`);
export const SendHorizontal = icon("SendHorizontal", `<path d="M12 19V5.5M6 11.5l6-6 6 6"/>`);
export const Paperclip = icon("Paperclip", `<path d="m20 11.5-8.2 8.2a5 5 0 0 1-7-7l8.5-8.5a3.3 3.3 0 0 1 4.7 4.7l-8.4 8.4a1.7 1.7 0 0 1-2.4-2.4l7.7-7.7"/>`);
export const Smile = icon("Smile", `<circle cx="12" cy="12" r="9"/><path d="M8.5 14.5a4.5 4.5 0 0 0 7 0"/><path d="M9 9.5h.01M15 9.5h.01"/>`);
export const SmilePlus = icon("SmilePlus", `<path d="M20.9 11.2A9 9 0 1 1 12.8 3"/><path d="M8.5 14.5a4.5 4.5 0 0 0 7 0"/><path d="M9 9.5h.01M15 9.5h.01"/><path d="M19 2.5v5M16.5 5h5"/>`);
export const Copy = icon("Copy", `<rect x="8" y="8" width="12" height="12" rx="2.5"/><path d="M16 8V6a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v8a2 2 0 0 0 2 2h2"/>`);
// Formatting in the message bar.
export const Bold = icon("Bold", `<path d="M7 5h5.5a3.5 3.5 0 0 1 0 7H7zM7 12h6.5a3.5 3.5 0 0 1 0 7H7z"/>`);
export const Italic = icon("Italic", `<path d="M10 5h8M6 19h8M14 5l-4 14"/>`);
export const Strikethrough = icon("Strikethrough", `<path d="M4 12h16"/><path d="M16.5 7.5A4.5 3 0 0 0 12 5c-2.5 0-4.5 1.3-4.5 3.2 0 1.5 1 2.4 2.5 3"/><path d="M7.5 16c.5 1.8 2.2 3 4.5 3 2.6 0 4.5-1.3 4.5-3.3 0-.6-.2-1.2-.5-1.7"/>`);
export const Code = icon("Code", `<path d="M9 7l-5 5 5 5M15 7l5 5-5 5"/>`);
export const Pencil = icon("Pencil", `<path d="M14.5 5.5 18.5 9.5M4 20l1-4.5L15.5 5a2 2 0 0 1 3 0l.5.5a2 2 0 0 1 0 3L8.5 19z"/>`);
export const Eraser = icon("Eraser", `<path d="m7.2 20.5-3.5-3.5a2 2 0 0 1 0-2.8l9.9-9.9a2 2 0 0 1 2.8 0l4.1 4.1a2 2 0 0 1 0 2.8L11.6 20.5z"/><path d="M20.5 20.5h-9M8.5 9.5l6 6"/>`);
export const Trash2 = icon("Trash2", `<path d="M4 7h16M10 11v6M14 11v6M6 7l1 12.5a1.5 1.5 0 0 0 1.5 1.5h7a1.5 1.5 0 0 0 1.5-1.5L18 7M9 7V4.5h6V7"/>`);
export const Pin = icon("Pin", `<path d="M12 16.5V21"/><path d="M8.5 3.5h7l-1 6 3 3v2.5h-11V12.5l3-3z"/>`);
export const PinOff = icon("PinOff", `<path d="M12 16.5V21"/><path d="M8.5 3.5h7l-1 6 3 3v2.5h-11V12.5l3-3z"/><path d="m3 3 18 18"/>`);
export const Inbox = icon("Inbox", `<path d="M3 13h5l1.5 3h5l1.5-3h5"/><path d="M5.8 5h12.4L21 13v5a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-5z"/>`);
export const MailOpen = icon("MailOpen", `<path d="M3.5 10 12 4.5l8.5 5.5v8a2.5 2.5 0 0 1-2.5 2.5H6A2.5 2.5 0 0 1 3.5 18z"/><path d="m3.5 10 8.5 6 8.5-6"/>`);
export const Bell = icon("Bell", `<path d="M6 16v-5a6 6 0 0 1 12 0v5l1.5 2h-15z"/><path d="M10 21h4"/>`);
export const BellOff = icon("BellOff", `<path d="M8.6 5.6A6 6 0 0 1 18 11v4"/><path d="M6 11v5l-1.5 2H17"/><path d="M10 21h4"/><path d="m3 3 18 18"/>`);
export const BookOpen = icon("BookOpen", `<path d="M12 6.5C10.5 5 8 4.5 3.5 4.5v14c4.5 0 7 .5 8.5 2 1.5-1.5 4-2 8.5-2v-14c-4.5 0-7 .5-8.5 2z"/><path d="M12 6.5v14"/>`);
export const File = icon("File", `<path d="M14 3H7.5A2.5 2.5 0 0 0 5 5.5v13A2.5 2.5 0 0 0 7.5 21h9a2.5 2.5 0 0 0 2.5-2.5V8z"/><path d="M14 3v5h5"/>`);
export const FileText = icon("FileText", `<path d="M14 3H7.5A2.5 2.5 0 0 0 5 5.5v13A2.5 2.5 0 0 0 7.5 21h9a2.5 2.5 0 0 0 2.5-2.5V8z"/><path d="M14 3v5h5"/><path d="M8.5 13h7M8.5 16.5h4.5"/>`);
export const FileArchive = icon("FileArchive", `<path d="M14 3H7.5A2.5 2.5 0 0 0 5 5.5v13A2.5 2.5 0 0 0 7.5 21h9a2.5 2.5 0 0 0 2.5-2.5V8z"/><path d="M14 3v5h5"/><path d="M10 7h1.5M10 10h1.5"/><rect x="9" y="13" width="4" height="4.5" rx="1.25"/>`);
export const FileLock2 = icon("FileLock2", `<path d="M14 3H7.5A2.5 2.5 0 0 0 5 5.5v13A2.5 2.5 0 0 0 7.5 21h9a2.5 2.5 0 0 0 2.5-2.5V8z"/><path d="M14 3v5h5"/><rect x="8.5" y="13.5" width="7" height="5" rx="1.25"/><path d="M10 13.5V12a2 2 0 0 1 4 0v1.5"/>`);
export const Folder = icon("Folder", `<path d="M3.5 7.5A2.5 2.5 0 0 1 6 5h3.5l2 2.5H18a2.5 2.5 0 0 1 2.5 2.5v7.5A2.5 2.5 0 0 1 18 20H6a2.5 2.5 0 0 1-2.5-2.5z"/>`);
export const FolderPlus = icon("FolderPlus", `<path d="M3.5 7.5A2.5 2.5 0 0 1 6 5h3.5l2 2.5H18a2.5 2.5 0 0 1 2.5 2.5v7.5A2.5 2.5 0 0 1 18 20H6a2.5 2.5 0 0 1-2.5-2.5z"/><path d="M12 11v6M9 14h6"/>`);
export const FolderInput = icon("FolderInput", `<path d="M3.5 10.5v-3A2.5 2.5 0 0 1 6 5h3.5l2 2.5H18a2.5 2.5 0 0 1 2.5 2.5v7.5A2.5 2.5 0 0 1 18 20H6a2.5 2.5 0 0 1-2.5-2.5v-.5"/><path d="M2 14h9M8.5 11.5 11 14l-2.5 2.5"/>`);
export const ImagePlus = icon("ImagePlus", `<path d="M21 12v5.5a2.5 2.5 0 0 1-2.5 2.5h-13A2.5 2.5 0 0 1 3 17.5v-11A2.5 2.5 0 0 1 5.5 4H12"/><circle cx="9" cy="10" r="2"/><path d="m21 16-5-5-8.5 9"/><path d="M19 3v5M16.5 5.5h5"/>`);
export const Film = icon("Film", `<rect x="3" y="3.5" width="18" height="17" rx="2.5"/><path d="M7.5 3.5v17M16.5 3.5v17M3 8h4.5M3 12h18M3 16h4.5M16.5 8H21M16.5 16H21"/>`);
export const Printer = icon("Printer", `<path d="M7 8V4.5A1 1 0 0 1 8 3.5h8a1 1 0 0 1 1 1V8"/><path d="M7 17H5.5A2.5 2.5 0 0 1 3 14.5v-4A2.5 2.5 0 0 1 5.5 8h13a2.5 2.5 0 0 1 2.5 2.5v4a2.5 2.5 0 0 1-2.5 2.5H17"/><rect x="7" y="13.5" width="10" height="7" rx="1"/>`);
export const Phone = icon("Phone", `<path d="M5.2 3.5h3.1l1.7 4.4-2.3 1.5a11 11 0 0 0 6.9 6.9l1.5-2.3 4.4 1.7v3.1a1.7 1.7 0 0 1-1.8 1.7A16.5 16.5 0 0 1 3.5 5.3a1.7 1.7 0 0 1 1.7-1.8z"/>`);
export const PhoneIncoming = icon("PhoneIncoming", `<path d="M5.2 3.5h3.1l1.7 4.4-2.3 1.5a11 11 0 0 0 6.9 6.9l1.5-2.3 4.4 1.7v3.1a1.7 1.7 0 0 1-1.8 1.7A16.5 16.5 0 0 1 3.5 5.3a1.7 1.7 0 0 1 1.7-1.8z"/><path d="M20.5 3.5 15 9M15 4.5V9h4.5"/>`);
export const PhoneOutgoing = icon("PhoneOutgoing", `<path d="M5.2 3.5h3.1l1.7 4.4-2.3 1.5a11 11 0 0 0 6.9 6.9l1.5-2.3 4.4 1.7v3.1a1.7 1.7 0 0 1-1.8 1.7A16.5 16.5 0 0 1 3.5 5.3a1.7 1.7 0 0 1 1.7-1.8z"/><path d="m15 9 5.5-5.5M16 3.5h4.5V8"/>`);
export const PhoneMissed = icon("PhoneMissed", `<path d="M5.2 3.5h3.1l1.7 4.4-2.3 1.5a11 11 0 0 0 6.9 6.9l1.5-2.3 4.4 1.7v3.1a1.7 1.7 0 0 1-1.8 1.7A16.5 16.5 0 0 1 3.5 5.3a1.7 1.7 0 0 1 1.7-1.8z"/><path d="m15 3.5 5.5 5.5M20.5 3.5 15 9"/>`);
export const PhoneOff = icon("PhoneOff", `<path d="M3.5 13.4a2.4 2.4 0 0 1 1.1-2.5A11 11 0 0 1 19.4 10.9a2.4 2.4 0 0 1 1.1 2.5v2.2a1.5 1.5 0 0 1-1.8 1.5l-2.3-.4a1.5 1.5 0 0 1-1.2-1.3l.2-3A7 7 0 0 0 8.6 12.4l.2 3a1.5 1.5 0 0 1-1.2 1.3l-2.3.4a1.5 1.5 0 0 1-1.8-1.5z"/>`);
export const Mic = icon("Mic", `<rect x="9" y="3" width="6" height="11" rx="3"/><path d="M5.5 11a6.5 6.5 0 0 0 13 0M12 17.5V21"/>`);
export const MicOff = icon("MicOff", `<path d="m3 3 18 18"/><path d="M15 9.4V6a3 3 0 0 0-5.7-1.3M9 9v2a3 3 0 0 0 5.1 2.1"/><path d="M5.5 11a6.5 6.5 0 0 0 10.9 4.8M18.5 11a6.4 6.4 0 0 1-.5 2.5M12 17.5V21"/>`);
export const Headphones = icon("Headphones", `<path d="M4 15.5V12a8 8 0 0 1 16 0v3.5"/><rect x="3.5" y="14" width="4.5" height="7" rx="2"/><rect x="16" y="14" width="4.5" height="7" rx="2"/>`);
export const HeadphoneOff = icon("HeadphoneOff", `<path d="M4 15.5V12a8 8 0 0 1 12.4-6.7M19.2 8.6A8 8 0 0 1 20 12v3.5"/><rect x="3.5" y="14" width="4.5" height="7" rx="2"/><path d="M16 16v3a2 2 0 0 0 2 2h.5a2 2 0 0 0 2-2v-3"/><path d="m3 3 18 18"/>`);
export const Volume2 = icon("Volume2", `<path d="M4 9.5v5h3.5L12 18.5v-13L7.5 9.5z"/><path d="M15.5 9a4 4 0 0 1 0 6M18.5 6.5a7.5 7.5 0 0 1 0 11"/>`);
export const VolumeOff = icon("VolumeOff", `<path d="M4 9.5v5h3.5L12 18.5v-13L7.5 9.5z"/><path d="M15.5 9a4 4 0 0 1 0 6M18.5 6.5a7.5 7.5 0 0 1 0 11"/><path d="m3 3 18 18"/>`);
export const Video = icon("Video", `<rect x="3" y="6" width="13" height="12" rx="2.5"/><path d="m16 10.5 5-3v9l-5-3"/>`);
export const VideoOff = icon("VideoOff", `<rect x="3" y="6" width="13" height="12" rx="2.5"/><path d="m16 10.5 5-3v9l-5-3"/><path d="m3 3 18 18"/>`);
export const Radio = icon("Radio", `<circle cx="12" cy="12" r="2"/><path d="M7.8 16.2a6 6 0 0 1 0-8.4M16.2 7.8a6 6 0 0 1 0 8.4M4.9 19.1a10 10 0 0 1 0-14.2M19.1 4.9a10 10 0 0 1 0 14.2"/>`);
export const Gamepad2 = icon("Gamepad2", `<path d="M8 6.5h8a5 5 0 0 1 5 5v3.75a2.25 2.25 0 0 1-4.1 1.3L15.25 14h-6.5L7.1 16.55a2.25 2.25 0 0 1-4.1-1.3V11.5a5 5 0 0 1 5-5z"/><path d="M8.5 8.75v3M7 10.25h3"/><path d="M15 11.25h.01M17 9.25h.01" stroke-width="2.25"/>`);
export const Monitor = icon("Monitor", `<rect x="3" y="4" width="18" height="12.5" rx="2.5"/><path d="M8.5 20.5h7M12 16.5v4"/>`);
export const MonitorUp = icon("MonitorUp", `<rect x="3" y="4" width="18" height="12.5" rx="2.5"/><path d="M8.5 20.5h7M12 16.5v4"/><path d="M12 13V7.5M9.5 10 12 7.5l2.5 2.5"/>`);
export const MonitorX = icon("MonitorX", `<rect x="3" y="4" width="18" height="12.5" rx="2.5"/><path d="M8.5 20.5h7M12 16.5v4"/><path d="m9.5 7.75 5 5M14.5 7.75l-5 5"/>`);
export const MonitorSmartphone = icon("MonitorSmartphone", `<path d="M17 8V6.5A2.5 2.5 0 0 0 14.5 4h-9A2.5 2.5 0 0 0 3 6.5v6A2.5 2.5 0 0 0 5.5 15H12"/><path d="M6.5 19.5h5M9 15v4.5"/><rect x="15" y="10.5" width="6" height="10" rx="1.75"/>`);
export const AppWindow = icon("AppWindow", `<rect x="3" y="4" width="18" height="16" rx="2.5"/><path d="M3 8.5h18"/><path d="M6.5 6.25h.01M9 6.25h.01" stroke-width="2.25"/>`);
export const Laptop = icon("Laptop", `<rect x="4.5" y="5" width="15" height="10.5" rx="2"/><path d="M2.5 19h19"/>`);
export const Smartphone = icon("Smartphone", `<rect x="6.5" y="2.5" width="11" height="19" rx="2.5"/><path d="M11 18.5h2"/>`);
export const Cpu = icon("Cpu", `<rect x="6" y="6" width="12" height="12" rx="2"/><rect x="9.5" y="9.5" width="5" height="5" rx="1"/><path d="M9.5 2.5V6M14.5 2.5V6M9.5 18v3.5M14.5 18v3.5M2.5 9.5H6M2.5 14.5H6M18 9.5h3.5M18 14.5h3.5"/>`);
export const HardDrive = icon("HardDrive", `<rect x="3" y="12.5" width="18" height="7.5" rx="2"/><path d="M3 14.5 6 5.8A2 2 0 0 1 7.9 4.5h8.2a2 2 0 0 1 1.9 1.3l3 8.7"/><path d="M7 16.25h.01M10.5 16.25h.01" stroke-width="2.25"/>`);
export const Server = icon("Server", `<rect x="3" y="4" width="18" height="7" rx="2"/><rect x="3" y="13" width="18" height="7" rx="2"/><path d="M7 7.5h.01M7 16.5h.01" stroke-width="2.5"/>`);
export const ServerOff = icon("ServerOff", `<rect x="3" y="4" width="18" height="7" rx="2"/><rect x="3" y="13" width="18" height="7" rx="2"/><path d="M7 7.5h.01M7 16.5h.01" stroke-width="2.5"/><path d="m3 3 18 18"/>`);
export const Database = icon("Database", `<ellipse cx="12" cy="6" rx="7.5" ry="3"/><path d="M4.5 6v12c0 1.7 3.4 3 7.5 3s7.5-1.3 7.5-3V6"/><path d="M4.5 12c0 1.7 3.4 3 7.5 3s7.5-1.3 7.5-3"/>`);
export const Cloud = icon("Cloud", `<path d="M7.5 19h10a4 4 0 0 0 .6-7.95A6 6 0 0 0 6.6 9.6 4.75 4.75 0 0 0 7.5 19z"/>`);
export const CloudOff = icon("CloudOff", `<path d="M7.5 19h10a4 4 0 0 0 .6-7.95A6 6 0 0 0 6.6 9.6 4.75 4.75 0 0 0 7.5 19z"/><path d="m3 3 18 18"/>`);
export const Wifi = icon("Wifi", `<path d="M2.5 9a14 14 0 0 1 19 0M5.5 12.5a9.5 9.5 0 0 1 13 0M8.5 16a5 5 0 0 1 7 0"/><path d="M12 19.5h.01" stroke-width="2.5"/>`);
export const WifiOff = icon("WifiOff", `<path d="M2.5 9a14 14 0 0 1 19 0M5.5 12.5a9.5 9.5 0 0 1 13 0M8.5 16a5 5 0 0 1 7 0"/><path d="M12 19.5h.01" stroke-width="2.5"/><path d="m3 3 18 18"/>`);
export const LayoutGrid = icon("LayoutGrid", `<rect x="4" y="4" width="6.5" height="6.5" rx="2"/><rect x="13.5" y="4" width="6.5" height="6.5" rx="2"/><rect x="4" y="13.5" width="6.5" height="6.5" rx="2"/><rect x="13.5" y="13.5" width="6.5" height="6.5" rx="2"/>`);
export const PanelLeft = icon("PanelLeft", `<rect x="3" y="4" width="18" height="16" rx="2.5"/><path d="M9 4v16"/>`);
export const PanelRight = icon("PanelRight", `<rect x="3" y="4" width="18" height="16" rx="2.5"/><path d="M15 4v16"/>`);
export const PanelRightClose = icon("PanelRightClose", `<rect x="3" y="4" width="18" height="16" rx="2.5"/><path d="M15 4v16"/><path d="m8 9.5 2.5 2.5L8 14.5"/>`);
export const SlidersHorizontal = icon("SlidersHorizontal", `<path d="M4 7h9M17 7h3M4 17h3M11 17h9"/><circle cx="15" cy="7" r="2"/><circle cx="9" cy="17" r="2"/>`);
export const Settings = icon("Settings", `<path d="M10.85 5.09 L10.48 2.88 L13.52 2.88 L13.15 5.09 L16.07 6.30 L17.38 4.47 L19.53 6.62 L17.70 7.93 L18.91 10.85 L21.12 10.48 L21.12 13.52 L18.91 13.15 L17.70 16.07 L19.53 17.38 L17.38 19.53 L16.07 17.70 L13.15 18.91 L13.52 21.12 L10.48 21.12 L10.85 18.91 L7.93 17.70 L6.62 19.53 L4.47 17.38 L6.30 16.07 L5.09 13.15 L2.88 13.52 L2.88 10.48 L5.09 10.85 L6.30 7.93 L4.47 6.62 L6.62 4.47 L7.93 6.30z"/><circle cx="12" cy="12" r="3"/>`);
export const Search = icon("Search", `<circle cx="11" cy="11" r="6.5"/><path d="m20 20-4.2-4.2"/>`);
export const Users = icon("Users", `<circle cx="9" cy="8" r="3.5"/><path d="M2.5 20a6.5 6.5 0 0 1 13 0"/><path d="M16 4.6a3.5 3.5 0 0 1 0 6.8M18 14a6.5 6.5 0 0 1 3.5 6"/>`);
export const UserPlus = icon("UserPlus", `<circle cx="9.5" cy="8" r="3.5"/><path d="M3 20a6.5 6.5 0 0 1 13 0"/><path d="M19 8.5v5M16.5 11h5"/>`);
export const UserMinus = icon("UserMinus", `<circle cx="9.5" cy="8" r="3.5"/><path d="M3 20a6.5 6.5 0 0 1 13 0"/><path d="M16.5 11h5"/>`);
export const Lock = icon("Lock", `<rect x="5" y="10.5" width="14" height="10" rx="2.5"/><path d="M8.5 10.5V8a3.5 3.5 0 0 1 7 0v2.5"/>`);
export const KeyRound = icon("KeyRound", `<circle cx="8" cy="15" r="4"/><path d="m11 12 9-9M17 6l3 3M15 8l2 2"/>`);
export const Keyboard = icon("Keyboard", `<rect x="3" y="6" width="18" height="12" rx="2.5"/><path d="M7 10h.01M10.33 10h.01M13.67 10h.01M17 10h.01M7 13.5h.01M17 13.5h.01" stroke-width="2.25"/><path d="M10 14.5h4"/>`);
export const Fingerprint = icon("Fingerprint", `<path d="M12 11v3.5a6 6 0 0 1-1.6 4.1"/><path d="M8.5 11a3.5 3.5 0 0 1 7 0v2.5"/><path d="M15.4 16.8a13 13 0 0 1-1 3.7"/><path d="M5.5 15.5V11a6.5 6.5 0 0 1 11.7-3.9"/><path d="M18.5 10.8V13"/><path d="M7.4 19.2a9 9 0 0 0 1.1-3.2"/>`);
export const Eye = icon("Eye", `<path d="M2.5 12S6 5.5 12 5.5 21.5 12 21.5 12 18 18.5 12 18.5 2.5 12 2.5 12z"/><circle cx="12" cy="12" r="3"/>`);
export const EyeOff = icon("EyeOff", `<path d="M9.9 5.8A9.6 9.6 0 0 1 12 5.5c6 0 9.5 6.5 9.5 6.5a17 17 0 0 1-2.4 3.2M6.6 6.6C4 8.3 2.5 12 2.5 12s3.5 6.5 9.5 6.5c1.9 0 3.5-.6 4.9-1.5"/><path d="M9.9 9.9a3 3 0 0 0 4.2 4.2"/><path d="m3 3 18 18"/>`);
export const ShieldCheck = icon("ShieldCheck", `<path d="M12 3 5 6v5.5c0 4.3 3 8 7 9.5 4-1.5 7-5.2 7-9.5V6z"/><path d="m9 12 2 2 4-4"/>`);
export const Activity = icon("Activity", `<path d="M3 12h4l2.5-6.5 5 13L17 12h4"/>`);
export const Archive = icon("Archive", `<rect x="3" y="4" width="18" height="5" rx="1.5"/><path d="M5 9v9a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V9M10 13h4"/>`);
export const Camera = icon("Camera", `<path d="M4.5 7.5h2L8.5 5h7l2 2.5h2A1.5 1.5 0 0 1 21 9v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V9a1.5 1.5 0 0 1 1.5-1.5z"/><circle cx="12" cy="13" r="3.5"/>`);
export const LockKeyhole = icon("LockKeyhole", `<rect x="5" y="10.5" width="14" height="10" rx="2.5"/><path d="M8.5 10.5V8a3.5 3.5 0 0 1 7 0v2.5"/><circle cx="12" cy="14.6" r="1.2"/><path d="M12 15.8v1.7"/>`);
export const Moon = icon("Moon", `<path d="M20 14.5A8.5 8.5 0 1 1 9.5 4a6.5 6.5 0 0 0 10.5 10.5z"/>`);
export const Sun = icon("Sun", `<circle cx="12" cy="12" r="4"/><path d="M12 2.5v2M12 19.5v2M2.5 12h2M19.5 12h2M5.3 5.3l1.4 1.4M17.3 17.3l1.4 1.4M5.3 18.7l1.4-1.4M17.3 6.7l1.4-1.4"/>`);
export const Palette = icon("Palette", `<path d="M12 3a9 9 0 0 0 0 18c1.1 0 1.8-.8 1.8-1.7 0-.5-.2-.9-.5-1.3-.3-.3-.5-.8-.5-1.3 0-1 .8-1.7 1.7-1.7h2a4.5 4.5 0 0 0 4.5-4.5C21 6.4 17 3 12 3z"/><path d="M7.5 11.5h.01M10 7.5h.01M14.5 7.5h.01M17 11h.01" stroke-width="2.5"/>`);
export const Power = icon("Power", `<path d="M12 3v8.5"/><path d="M7 6.3a8 8 0 1 0 10 0"/>`);
export const QrCode = icon("QrCode", `<rect x="3.5" y="3.5" width="6.5" height="6.5" rx="1.5"/><rect x="14" y="3.5" width="6.5" height="6.5" rx="1.5"/><rect x="3.5" y="14" width="6.5" height="6.5" rx="1.5"/><path d="M14 14h2.5v2.5M17.5 20.5h3v-3"/><path d="M6.75 6.75h.01M17.25 6.75h.01M6.75 17.25h.01M20.5 14h.01M14 20.5h.01" stroke-width="2.25"/>`);
export const UserRound = icon("UserRound", `<circle cx="12" cy="8" r="4"/><path d="M4.5 20.5a7.5 7.5 0 0 1 15 0"/>`);
export const ShieldAlert = icon("ShieldAlert", `<path d="M12 3 5 6v5.5c0 4.3 3 8 7 9.5 4-1.5 7-5.2 7-9.5V6z"/><path d="M12 8v4.5"/><path d="M12 15.8h.01" stroke-width="2.25"/>`);

/** Same as `Settings`, for files that already use that name. */
export const SettingsIcon = Settings;
