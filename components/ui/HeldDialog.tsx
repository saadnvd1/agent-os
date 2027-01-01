"use client";

import { useSnapshot } from "valtio";
import { answerHeld, heldStore } from "@/data/held/goAhead";
import { Button } from "./button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "./dialog";

export function HeldDialog() {
  const { held } = useSnapshot(heldStore);
  return (
    <Dialog open={!!held} onOpenChange={(open) => !open && answerHeld(false)}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>The project says no</DialogTitle>
          <DialogDescription className="break-words">
            {held?.name}: {held?.reason}
          </DialogDescription>
        </DialogHeader>
        <DialogFooter>
          <Button
            variant="outline"
            className="h-11"
            onClick={() => answerHeld(false)}
          >
            Cancel
          </Button>
          <Button className="h-11" onClick={() => answerHeld(true)}>
            Go ahead anyway
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
