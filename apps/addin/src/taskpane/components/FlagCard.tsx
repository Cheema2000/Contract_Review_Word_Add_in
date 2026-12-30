import * as React from "react";
import {
  Badge,
  Body1,
  Button,
  Caption1,
  Card,
  CardFooter,
  CardHeader,
  Spinner,
  makeStyles,
  tokens,
} from "@fluentui/react-components";
import { CheckmarkCircle16Filled, Comment16Regular, Edit16Regular } from "@fluentui/react-icons";
import type { RiskFlag, Severity } from "@contract-review/shared";
import { prettyContractName, shorten } from "../format";

/** What has happened to this flag in the document. */
export type FlagAction =
  | { status: "idle" }
  | { status: "working"; what: "redline" | "comment" }
  | { status: "applied"; what: "redline" | "comment"; summary?: string }
  | { status: "error"; message: string };

const SEVERITY_BADGE: Record<Severity, { color: "danger" | "warning" | "informative"; label: string }> = {
  high: { color: "danger", label: "High" },
  medium: { color: "warning", label: "Medium" },
  low: { color: "informative", label: "Low" },
};

const useStyles = makeStyles({
  quote: {
    margin: 0,
    paddingLeft: tokens.spacingHorizontalS,
    borderLeft: `3px solid ${tokens.colorNeutralStroke1}`,
    color: tokens.colorNeutralForeground2,
    fontStyle: "italic",
  },
  muted: { color: tokens.colorNeutralForeground3 },
  applied: { display: "flex", alignItems: "center", gap: tokens.spacingHorizontalXS, color: tokens.colorPaletteGreenForeground1 },
  error: { color: tokens.colorPaletteRedForeground1 },
  citations: { display: "flex", flexDirection: "column", gap: tokens.spacingVerticalXS, marginTop: tokens.spacingVerticalXS },
  summary: { cursor: "pointer", color: tokens.colorBrandForeground1 },
  location: { color: tokens.colorNeutralForeground3, cursor: "pointer", ":hover": { textDecoration: "underline" } },
});

interface FlagCardProps {
  flag: RiskFlag;
  action: FlagAction;
  onRedline: () => void;
  onComment: () => void;
  /** Whole-document review: where the clause is ("¶ 7 · Limitation of Liability"). Clicking it jumps there. */
  location?: string;
  onJump?: () => void;
}

/** One risk flag: severity, the rule it breaks, why, the words that cause it, citations and actions. */
export const FlagCard: React.FC<FlagCardProps> = ({ flag, action, onRedline, onComment, location, onJump }) => {
  const styles = useStyles();
  const badge = SEVERITY_BADGE[flag.severity];
  const busy = action.status === "working";

  return (
    <Card size="small">
      {location && (
        <Caption1 className={styles.location} onClick={onJump} title="Show in document" role="link">
          {location}
        </Caption1>
      )}
      <CardHeader
        image={<Badge appearance="filled" color={badge.color}>{badge.label}</Badge>}
        header={<Body1><strong>{flag.ruleTitle}</strong></Body1>}
        description={<Caption1 className={styles.muted}>Rule {flag.ruleId}</Caption1>}
      />
      <Body1>{flag.explanation}</Body1>
      {flag.quote && (
        <blockquote className={styles.quote} onClick={onJump} style={onJump ? { cursor: "pointer" } : undefined}>
          “{shorten(flag.quote, 300)}”
        </blockquote>
      )}

      {/* Citations: the playbook rule behind the flag, and how real contracts word it. */}
      <details>
        <summary className={styles.summary}>
          <Caption1>
            Citations: rule {flag.ruleId}
            {flag.precedents.length > 0 && ` · ${flag.precedents.length} precedent${flag.precedents.length === 1 ? "" : "s"}`}
          </Caption1>
        </summary>
        <div className={styles.citations}>
          <Caption1>
            <strong>Playbook position ({flag.ruleId}):</strong> {flag.preferredLanguage}
          </Caption1>
          {flag.precedents.map((p) => (
            <Caption1 key={p.id} title={p.text}>
              <strong>Precedent · {p.category}</strong> ({prettyContractName(p.contract)}): “{shorten(p.text, 280)}”
            </Caption1>
          ))}
        </div>
      </details>

      {action.status === "applied" && (
        <Caption1 className={styles.applied}>
          <CheckmarkCircle16Filled />
          {action.what === "redline" ? `Tracked change and comment added. ${action.summary ?? ""}` : "Comment added."}
        </Caption1>
      )}
      {action.status === "error" && <Caption1 className={styles.error}>{action.message}</Caption1>}

      <CardFooter>
        <Button
          size="small"
          appearance="primary"
          icon={busy && action.what === "redline" ? <Spinner size="extra-tiny" /> : <Edit16Regular />}
          disabled={busy || (action.status === "applied" && action.what === "redline")}
          onClick={onRedline}
        >
          {busy && action.what === "redline" ? "Drafting…" : "Redline + comment"}
        </Button>
        <Button
          size="small"
          icon={busy && action.what === "comment" ? <Spinner size="extra-tiny" /> : <Comment16Regular />}
          disabled={busy || action.status === "applied"}
          onClick={onComment}
        >
          Comment only
        </Button>
      </CardFooter>
    </Card>
  );
};
