import * as React from "react";
import { useState } from "react";
import {
  Body1,
  Button,
  Caption1,
  Card,
  MessageBar,
  MessageBarBody,
  Spinner,
  Subtitle1,
  makeStyles,
  tokens,
} from "@fluentui/react-components";
import { DocumentSearch24Regular } from "@fluentui/react-icons";
import { EmptySelectionError, SelectionSnapshot, readSelection } from "../word";

/**
 * The pane is always in exactly one of these states. A "discriminated union"
 * (the `status` field decides which other fields exist) makes impossible
 * combinations such as "loading but also showing an error" unrepresentable.
 */
type PaneState =
  | { status: "idle" }
  | { status: "reading" }
  | { status: "done"; selection: SelectionSnapshot }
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
  quote: {
    whiteSpace: "pre-wrap",
    maxHeight: "40vh",
    overflowY: "auto",
    borderLeft: `3px solid ${tokens.colorBrandStroke1}`,
    paddingLeft: tokens.spacingHorizontalS,
  },
});

const App: React.FC = () => {
  const styles = useStyles();
  const [state, setState] = useState<PaneState>({ status: "idle" });

  const analyze = async () => {
    setState({ status: "reading" });
    try {
      const selection = await readSelection();
      setState({ status: "done", selection });
    } catch (err) {
      const message =
        err instanceof EmptySelectionError ? err.message : `Could not read the selection: ${String(err)}`;
      setState({ status: "error", message });
    }
  };

  return (
    <main className={styles.root}>
      <header className={styles.header}>
        <Subtitle1>Contract Review</Subtitle1>
        <Caption1 className={styles.muted}>Select a clause in the document, then click Analyze.</Caption1>
      </header>

      <Button
        appearance="primary"
        icon={<DocumentSearch24Regular />}
        onClick={analyze}
        disabled={state.status === "reading"}
      >
        Analyze selection
      </Button>

      {state.status === "reading" && <Spinner size="tiny" label="Reading selection…" />}

      {state.status === "error" && (
        <MessageBar intent="warning">
          <MessageBarBody>{state.message}</MessageBarBody>
        </MessageBar>
      )}

      {state.status === "done" && (
        <Card>
          <Caption1 className={styles.muted}>
            {state.selection.text.length} characters · {state.selection.paragraphs.length} paragraph
            {state.selection.paragraphs.length === 1 ? "" : "s"}
          </Caption1>
          <Body1 className={styles.quote}>{state.selection.text}</Body1>
        </Card>
      )}
    </main>
  );
};

export default App;
