import { useCallback, useMemo, useState } from "react";

export interface ChannelSetupSteps<Id extends string> {
  stepId: Id;
  stepIndex: number;
  /** Advance to a named step. Steps move forward only through their own controls. */
  goTo: (id: Id) => void;
  /**
   * Handler for `ChannelSetupWizard`'s stepper. Accepts an index and ignores
   * anything at or ahead of the current step, so the stepper can return to
   * finished work without skipping ahead of it.
   */
  onStepSelect: (index: number) => void;
}

/**
 * Step state for a channel setup wizard.
 *
 * Setup starts at the first step unless the caller names another, for a
 * channel that can tell an earlier sitting already finished one.
 */
export function useChannelSetupSteps<Id extends string>(
  ids: readonly Id[],
  initialId: Id = ids[0],
): ChannelSetupSteps<Id> {
  const [stepId, setStepId] = useState<Id>(initialId);

  const stepIndex = useMemo(() => ids.indexOf(stepId), [ids, stepId]);

  const goTo = useCallback((id: Id) => setStepId(id), []);

  const onStepSelect = useCallback(
    (index: number) => {
      if (index < stepIndex) {
        setStepId(ids[index]);
      }
    },
    [ids, stepIndex],
  );

  return { stepId, stepIndex, goTo, onStepSelect };
}
