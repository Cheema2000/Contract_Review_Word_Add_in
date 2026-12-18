import * as React from "react";
import { useState } from "react";
import {
  Body1,
  Button,
  Caption1,
  MessageBar,
  MessageBarBody,
  Spinner,
  Subtitle1,
  Subtitle2,
  makeStyles,
  tokens,
} from "@fluentui/react-components";
import { DocumentSearch24Regular } from "@fluentui/react-icons";
import { TRPCClientError } from "@trpc/client";
import type { ClauseAnalysis } from "@contract-review/shared";
import { EmptySelectionError, readSelection } from "../word";
import { api, PLAYBOOK_ID } from "../api";
import { FlagCard } from "./FlagCard";

/**
 * The pane is always in exactly one of these states. The `status` field decides which
 * other fields exist, so TypeScript won't let us read `analysis` before it exists.
 */
type PaneState =
  | { status: "idle" }
  | { status: "reading" }
  | { status: "analyzing"; text: string }
  | { status: "done"; text: string; analysis: ClauseAnalysis }
  | { status: "error"; message: string };

const useStyles = makeStyles({
  root: {
    display: "flex",
    flexDirection: "column",
    gap: tokens.spacingVerticalM,
    padding: tokens.spacingHorizontalL,
  },
  header: { display: "flex", flexDirection: "column", gap: tokens.spacingVerticalXXS },
  muted: { color: tokens.colorNeutralForeground3 },
  list: { display: "flex", flexDirection: "column", gap: tokens.spacingVerticalS },
});

const App: React.FC = () => {
  const styles = useStyles();
  const [state, setState] = useState<PaneState>({ status: "idle" });

  const analyze = async () => {
    setState({ status: "reading" });
    try {
      const { text } = await readSelection();
      setState({ status: "analyzing", text });
      // Fully typed: input and output types come from the server's router.
      const analysis = await api.review.analyzeClause.mutate({ text, playbookId: PLAYBOOK_ID });
      setState({ status: "done", text, analysis });
    } catch (err) {
      setState({ status: "error", message: describeError(err) });
    }
  };

  const busy = state.status === "reading" || state.status === "analyzing";

  return (
    <main className={styles.root}>
      <header className={styles.header}>
        <Subtitle1>Contract Review</Subtitle1>
        <Caption1 className={styles.muted}>Select a clause in the document, then click Analyze.</Caption1>
      </header>

      <Button appearance="primary" icon={<DocumentSearch24Regular />} onClick={analyze} disabled={busy}>
        Analyze selection
      </Button>

      {state.status === "reading" && <Spinner size="tiny" label="Reading selection…" />}
      {state.status === "analyzing" && <Spinner size="tiny" label="Reviewing against the playbook…" />}

      {state.status === "error" && (
        <MessageBar intent="warning">
          <MessageBarBody>{state.message}</MessageBarBody>
        </MessageBar>
      )}

      {state.status === "done" && <Results analysis={state.analysis} />}
    </main>
  );
};

const Results: React.FC<{ analysis: ClauseAnalysis }> = ({ analysis }) => {
  const styles = useStyles();
  const { flags } = analysis;

  return (
    <section className={styles.list}>
      <div>
        <Subtitle2>{analysis.clauseTypeLabel}</Subtitle2>
        <Caption1 className={styles.muted} block>
          {flags.length === 0 ? "No issues" : `${flags.length} issue${flags.length === 1 ? "" : "s"}`} · playbook v
          {analysis.playbook.version}
        </Caption1>
      </div>

      {analysis.clauseType === "other" && (
        <Body1>This clause isn't one of the types the playbook covers, so no rules were applied.</Body1>
      )}

      {flags.map((flag) => (
        <FlagCard key={flag.ruleId} flag={flag} />
      ))}
    </section>
  );
};

function describeError(err: unknown): string {
  if (err instanceof EmptySelectionError) return err.message;
  if (err instanceof TRPCClientError) {
    // No `data` means the request never got a tRPC answer: the server is down, or the
    // dev proxy answered 502/504 for it.
    if (!err.data) return "Can't reach the review server. Is it running? (npm run server:dev)";
    // Input validation errors arrive as a JSON list of zod issues: show the first.
    if (err.data.code === "BAD_REQUEST") {
      try {
        const issues = JSON.parse(err.message) as { message: string }[];
        return issues[0]?.message ?? err.message;
      } catch {
        return err.message;
      }
    }
    return err.message;
  }
  return `Something went wrong: ${String(err)}`;
}

export default App;
