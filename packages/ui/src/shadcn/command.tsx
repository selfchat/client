import { Command as Primitive } from "cmdk";
import type { ComponentProps } from "react";
import { Search } from "../icons";
import { cn } from "../cn";

// The searchable list from shadcn/ui, without its optional dialog.
export const Command = Primitive;
export const CommandEmpty = Primitive.Empty;

export function CommandInput(props: ComponentProps<typeof Primitive.Input>) {
  return (
    <div className="flex items-center gap-2 rounded-[10px] border border-line bg-pane px-3 focus-within:border-volt">
      <Search className="size-4 text-faint" />
      <Primitive.Input className="h-10 min-w-0 flex-1 bg-transparent text-sm outline-none placeholder:text-faint" {...props} />
    </div>
  );
}

export function CommandList({ className, ...props }: ComponentProps<typeof Primitive.List>) {
  return <Primitive.List className={cn("overflow-y-auto overscroll-contain", className)} {...props} />;
}

export function CommandItem({ className, ...props }: ComponentProps<typeof Primitive.Item>) {
  return <Primitive.Item className={cn("flex cursor-pointer items-center gap-2.5 rounded-[10px] px-2 py-1.5 data-[selected=true]:bg-hover", className)} {...props} />;
}
