"use client";

import { createContext, useContext, type ComponentProps, type ReactNode } from "react";

import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

import type { AiToolState } from "./tool-state";

/** AI SDK's approval shape: `approved` is unset until someone answers. */
export type ToolApproval = { id: string; approved?: boolean; reason?: string } | undefined;

type ConfirmationContextValue = { approval: ToolApproval; state: AiToolState };

const ConfirmationContext = createContext<ConfirmationContextValue | null>(null);

const useConfirmation = () => {
  const context = useContext(ConfirmationContext);
  if (!context) throw new Error("Confirmation components must be used within Confirmation");
  return context;
};

export type ConfirmationProps = ComponentProps<typeof Alert> & {
  approval?: ToolApproval;
  state: AiToolState;
};

export const Confirmation = ({ className, approval, state, ...props }: ConfirmationProps) => {
  if (!approval || state === "input-streaming" || state === "input-available") return null;
  return (
    <ConfirmationContext.Provider value={{ approval, state }}>
      <Alert className={cn("flex flex-col gap-2", className)} {...props} />
    </ConfirmationContext.Provider>
  );
};

export type ConfirmationTitleProps = ComponentProps<typeof AlertDescription>;

export const ConfirmationTitle = ({ className, ...props }: ConfirmationTitleProps) => (
  <AlertDescription className={cn("inline", className)} {...props} />
);

const isResponded = (state: AiToolState) =>
  state === "approval-responded" || state === "output-denied" || state === "output-available";

/** Shown while the request waits for a person. */
export const ConfirmationRequest = ({ children }: { children?: ReactNode }) => {
  const { state } = useConfirmation();
  return state === "approval-requested" ? children : null;
};

/** Shown once the request was approved. */
export const ConfirmationAccepted = ({ children }: { children?: ReactNode }) => {
  const { approval, state } = useConfirmation();
  return approval?.approved === true && isResponded(state) ? children : null;
};

/** Shown once the request was refused. */
export const ConfirmationRejected = ({ children }: { children?: ReactNode }) => {
  const { approval, state } = useConfirmation();
  return approval?.approved === false && isResponded(state) ? children : null;
};

export type ConfirmationActionsProps = ComponentProps<"div">;

export const ConfirmationActions = ({ className, ...props }: ConfirmationActionsProps) => {
  const { state } = useConfirmation();
  if (state !== "approval-requested") return null;
  return <div className={cn("flex flex-wrap items-center gap-1.5 self-start", className)} {...props} />;
};

export type ConfirmationActionProps = ComponentProps<typeof Button>;

export const ConfirmationAction = (props: ConfirmationActionProps) => <Button size="sm" type="button" {...props} />;
