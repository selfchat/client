import { AnimatePresence, motion } from "motion/react";
import { Download } from "@selfchat/ui/icons";
import { Shimmer, collapse } from "@selfchat/ui";
import { useFilesLeft } from "../core/queries";

/**
 * Under the chat list while pictures and files are still on their way to
 * this device: most of all just after it was added, when its history came
 * without the files and your other devices send them over.
 */
export function FilesArriving() {
  const left = useFilesLeft().data ?? 0;
  return (
    <AnimatePresence initial={false}>
      {left > 0 && (
        <motion.div key="files" {...collapse} className="overflow-hidden">
          <div role="status" className="mx-2 mb-1 flex items-center gap-2.5 rounded-xl bg-surface px-3 py-2 text-[12.5px] text-muted">
            <Download className="size-4 shrink-0" />
            <span className="min-w-0 flex-1 leading-snug">
              <Shimmer>Bringing your pictures and files to this device</Shimmer>
              <span className="block text-[11.5px] text-faint">
                {left} {left === 1 ? "file" : "files"} left. Keep your other devices online to speed it up.
              </span>
            </span>
          </div>
        </motion.div>
      )}
    </AnimatePresence>
  );
}
