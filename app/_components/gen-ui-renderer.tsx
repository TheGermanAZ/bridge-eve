"use client";

import type { Spec } from "@json-render/core";
import { defineRegistry, JSONUIProvider, Renderer } from "@json-render/react";
import { shadcnComponents } from "@json-render/shadcn";

import { cn } from "@/lib/utils";

import { meshCatalog } from "../_lib/gen-ui";

const { registry } = defineRegistry(meshCatalog, {
  components: {
    Card: shadcnComponents.Card,
    Stack: shadcnComponents.Stack,
    Grid: shadcnComponents.Grid,
    Heading: shadcnComponents.Heading,
    Text: shadcnComponents.Text,
    Badge: shadcnComponents.Badge,
    Alert: shadcnComponents.Alert,
    Table: shadcnComponents.Table,
    Progress: shadcnComponents.Progress,
    Separator: shadcnComponents.Separator,
    Accordion: shadcnComponents.Accordion,
    Tabs: shadcnComponents.Tabs,
  },
});

/**
 * Renders a spec already decoded by `app/_lib/gen-ui.ts` with the prebuilt shadcn components.
 * The catalog declares no actions, so a spec can lay out data but can't trigger anything.
 */
export function GenUiRenderer({
  spec,
  loading = false,
  className,
}: {
  readonly spec: Spec;
  readonly loading?: boolean;
  readonly className?: string;
}) {
  return (
    <div className={cn("gen-ui min-w-0 max-w-full text-[12.5px] text-foreground [&_[data-slot=card]]:min-w-0 [&_[data-slot=card-content]]:min-w-0", className)} data-gen-ui="">
      <JSONUIProvider registry={registry} initialState={spec.state ?? {}}>
        <Renderer spec={spec} registry={registry} loading={loading} />
      </JSONUIProvider>
    </div>
  );
}
