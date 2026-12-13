import * as Primitive from "@radix-ui/react-popover";
import type { ComponentProps } from "react";
import { motion } from "motion/react";
import { popDown } from "../motion";
import { cn } from "../cn";

export const Popover = Primitive.Root;
export const PopoverTrigger = Primitive.Trigger;

export function PopoverContent({ children, className, ...props }: ComponentProps<typeof Primitive.Content>) {
  return (
    <Primitive.Portal>
      <Primitive.Content sideOffset={6} collisionPadding={8} className="z-[70] outline-none" {...props}>
        <motion.div
          {...popDown}
          style={{ transformOrigin: "var(--radix-popover-content-transform-origin)" }}
          className={cn("max-h-[var(--radix-popover-content-available-height)] max-w-[calc(100vw-16px)] overflow-auto rounded-[14px] border border-line bg-surface p-2 text-fg shadow-pane", className)}
        >
          {children}
        </motion.div>
      </Primitive.Content>
    </Primitive.Portal>
  );
}
