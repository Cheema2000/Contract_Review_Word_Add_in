import * as React from "react";
import { useState } from "react";
import {
  Body1,
  Button,
  Caption1,
  MessageBar,
  MessageBarBody,
  ProgressBar,
  Spinner,
  Subtitle2,
  makeStyles,
  tokens,
} from "@fluentui/react-components";
import { DocumentBulletList24Regular, DocumentSearch24Regular } from "@fluentui/react-icons";
import { TRPCClientError } from "@trpc/client";
import { mapWithConcurrency, type ClauseAnalysis, type RiskFlag } from "@contract-review/shared";
import {
  EmptySelectionError,
  MIN_CLAUSE_CHARS,
  TextNotFoundError,
  UnsupportedWordError,
  addComment,
  applyRedline,
  readClauseText,
  readDocumentClauses,
  readSelection,
  selectClause,
  type ClauseRef,
} from "../word";
import { api, PLAYBOOK_ID } from "../api";
import { buildComment } from "../comments";
import { buildDocumentReview, type DocumentReview } from "../issues";
import { shorten } from "../format";
import { FlagCard, type FlagAction } from "./FlagCard";

/** How many clauses are analyzed at the same time in a whole-document review. */
const CONCURRENCY = 5;

/**
 * The pane is always in exactly one of these states. The `status` field decides which
 * other fields exist, so TypeScript won't let us read `analysis` before it exists.
 */
type PaneState =
  | { status: "idle" }
  | { status: "reading" }
  | { status: "analyzing"; clause: ClauseRef }
  | { status: "done"; clause: ClauseRef; analysis: ClauseAnalysis }
  | { status: "reviewing"; finished: number; total: number }
  | { status: "reviewed"; review: DocumentReview<ClauseRef> }
  | { status: "error"; message: string };

/** What has happened to each flag. Keyed by `${reviewId}:${ruleId}`, unique across the document. */
type FlagActions = Record<string, FlagAction>;
const flagKey = (analysis: ClauseAnalysis, flag: RiskFlag) => `${analysis.reviewId}:${flag.ruleId}`;

const useStyles = makeStyles({
  root: {
    display: "flex",
    flexDirection: "column",
    gap: tokens.spacingVerticalM,
    padding: tokens.spacingHorizontalL,
  },
  buttons: { display: "flex", flexDirection: "column", gap: tokens.spacingVerticalS },
  muted: { color: tokens.colorNeutralForeground3 },
  list: { display: "flex", flexDirection: "column", gap: tokens.spacingVerticalS },
});

const App: React.FC = () => {
  const styles = useStyles();
  const [state, setState] = useState<PaneState>({ status: "idle" });
  const [actions, setActions] = useState<FlagActions>({});

  const setAction = (key: string, action: FlagAction) => setActions((prev) => ({ ...prev, [key]: action }));

  const analyzeSelection = async () => {
    setState({ status: "reading" });
    setActions({});
    try {
      const { clause } = await readSelection();
      setState({ status: "analyzing", clause });
      // Fully typed: input and output types come from the server's router.
      const analysis = await api.review.analyzeClause.mutate({ text: clause.text, playbookId: PLAYBOOK_ID });
      setState({ status: "done", clause, analysis });
    } catch (err) {
      setState({ status: "error", message: describeError(err) });
    }
  };

  /**
   * Whole document: one paragraph = one clause, each sent to the SAME analyzeClause
   * procedure, at most 5 at a time. Failures are counted, not fatal.
   */
  const reviewDocument = async () => {
    setState({ status: "reading" });
    setActions({});
    try {
      const clauses = await readDocumentClauses();
      if (clauses.length === 0) {
        setState({ status: "error", message: `No paragraphs of ${MIN_CLAUSE_CHARS}+ characters to review in this document.` });
        return;
      }
      setState({ status: "reviewing", finished: 0, total: clauses.length });
      const results = await mapWithConcurrency(
        clauses,
        CONCURRENCY,
        (clause) => api.review.analyzeClause.mutate({ text: clause.text, playbookId: PLAYBOOK_ID }),
        (finished, total) => setState({ status: "reviewing", finished, total }),
      );
      setState({ status: "reviewed", review: buildDocumentReview(clauses, results) });
    } catch (err) {
      setState({ status: "error", message: describeError(err) });
    }
  };

  /** Ask the server for minimal edits, then apply them in Word as tracked changes + a comment. */
  const redline = async (clause: ClauseRef, analysis: ClauseAnalysis, flag: RiskFlag) => {
    const key = flagKey(analysis, flag);
    setAction(key, { status: "working", what: "redline" });
    try {
      // Draft from the clause as it is NOW: an earlier redline may have changed it.
      const currentText = await readClauseText(clause);
      const suggestion = await api.review.suggestRedline.mutate({
        reviewId: analysis.reviewId,
        clauseText: currentText,
        playbook: analysis.playbook,
        ruleId: flag.ruleId,
        explanation: flag.explanation,
      });
      await applyRedline(clause, suggestion, buildComment(flag, analysis.playbook, suggestion.summary));
      setAction(key, { status: "applied", what: "redline", summary: suggestion.summary });
    } catch (err) {
      setAction(key, { status: "error", message: describeError(err) });
    }
  };

  /** Comment only: no model call, no text change. */
  const comment = async (clause: ClauseRef, analysis: ClauseAnalysis, flag: RiskFlag) => {
    const key = flagKey(analysis, flag);
    setAction(key, { status: "working", what: "comment" });
    try {
      await addComment(clause, flag.quote, buildComment(flag, analysis.playbook));
      setAction(key, { status: "applied", what: "comment" });
    } catch (err) {
      setAction(key, { status: "error", message: describeError(err) });
    }
  };

  const jump = async (clause: ClauseRef, analysis: ClauseAnalysis, flag: RiskFlag) => {
    try {
      await selectClause(clause);
    } catch (err) {
      setAction(flagKey(analysis, flag), { status: "error", message: describeError(err) });
    }
  };

  const busy = state.status === "reading" || state.status === "analyzing" || state.status === "reviewing";

  const card = (clause: ClauseRef, analysis: ClauseAnalysis, flag: RiskFlag, location?: string) => (
    <FlagCard
      key={flagKey(analysis, flag)}
      flag={flag}
      action={actions[flagKey(analysis, flag)] ?? { status: "idle" }}
      onRedline={() => redline(clause, analysis, flag)}
      onComment={() => comment(clause, analysis, flag)}
      location={location}
      onJump={location ? () => jump(clause, analysis, flag) : undefined}
    />
  );

  return (
    <main className={styles.root}>
      <Caption1 className={styles.muted}>Select a clause and analyze it, or review the whole contract.</Caption1>

      <div className={styles.buttons}>
        <Button appearance="primary" icon={<DocumentSearch24Regular />} onClick={analyzeSelection} disabled={busy}>
          Analyze selection
        </Button>
        <Button icon={<DocumentBulletList24Regular />} onClick={reviewDocument} disabled={busy}>
          Review whole contract
        </Button>
      </div>

      {state.status === "reading" && <Spinner size="tiny" label="Reading the document…" />}
      {state.status === "analyzing" && <Spinner size="tiny" label="Reviewing against the playbook…" />}
      {state.status === "reviewing" && (
        <div>
          <Caption1 block>
            Reviewed {state.finished} of {state.total} paragraphs…
          </Caption1>
          <ProgressBar value={state.finished / state.total} />
        </div>
      )}

      {state.status === "error" && (
        <MessageBar intent="warning">
          <MessageBarBody>{state.message}</MessageBarBody>
        </MessageBar>
      )}

      {state.status === "done" && (
        <section className={styles.list}>
          <div>
            <Subtitle2>{state.analysis.clauseTypeLabel}</Subtitle2>
            <Caption1 className={styles.muted} block>
              {issueCount(state.analysis.flags.length)} · playbook v{state.analysis.playbook.version}
              {state.analysis.cached && " · from cache"}
            </Caption1>
          </div>
          {state.analysis.clauseType === "other" && (
            <Body1>This clause isn't one of the types the playbook covers, so no rules were applied.</Body1>
          )}
          {state.analysis.flags.map((flag) => card(state.clause, state.analysis, flag))}
        </section>
      )}

      {state.status === "reviewed" && (
        <section className={styles.list}>
          <div>
            <Subtitle2>Whole-contract review</Subtitle2>
            <Caption1 className={styles.muted} block>
              {issueCount(state.review.issues.length)} in {state.review.scanned} paragraphs
              {state.review.cachedCount > 0 && ` (${state.review.cachedCount} from cache)`} · click an issue to jump to it
            </Caption1>
          </div>
          {state.review.failed.count > 0 && (
            <MessageBar intent="warning">
              <MessageBarBody>
                {state.review.failed.count} paragraph{state.review.failed.count === 1 ? "" : "s"} couldn't be reviewed:{" "}
                {describeError(state.review.failed.firstError)}
              </MessageBarBody>
            </MessageBar>
          )}
          {state.review.issues.map(({ clause, index, analysis, flag }) =>
            card(clause, analysis, flag, `¶ ${index + 1} · ${analysis.clauseTypeLabel} · “${shorten(clause.text, 60)}”`),
          )}
        </section>
      )}
    </main>
  );
};

function issueCount(n: number): string {
  return n === 0 ? "No issues" : `${n} issue${n === 1 ? "" : "s"}`;
}

function describeError(err: unknown): string {
  // Our own Word errors already carry a sentence written for the user.
  if (err instanceof EmptySelectionError || err instanceof TextNotFoundError || err instanceof UnsupportedWordError) {
    return err.message;
  }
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
  // Errors thrown by Word itself (OfficeExtension.Error) have a code and a message.
  if (err instanceof Error) return `Word couldn't make the change: ${err.message}`;
  return `Something went wrong: ${String(err)}`;
}

export default App;
