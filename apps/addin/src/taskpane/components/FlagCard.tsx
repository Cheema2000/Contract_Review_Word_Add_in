import * as React from "react";
import { Badge, Body1, Caption1, Card, CardHeader, makeStyles, tokens } from "@fluentui/react-components";
import type { RiskFlag, Severity } from "@contract-review/shared";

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
});

/** One risk flag: severity, the rule it breaks, why, and the words that cause it. */
export const FlagCard: React.FC<{ flag: RiskFlag }> = ({ flag }) => {
  const styles = useStyles();
  const badge = SEVERITY_BADGE[flag.severity];

  return (
    <Card size="small">
      <CardHeader
        image={<Badge appearance="filled" color={badge.color}>{badge.label}</Badge>}
        header={<Body1><strong>{flag.ruleTitle}</strong></Body1>}
        description={<Caption1 className={styles.muted}>Rule {flag.ruleId}</Caption1>}
      />
      <Body1>{flag.explanation}</Body1>
      {flag.quote && <blockquote className={styles.quote}>“{flag.quote}”</blockquote>}
    </Card>
  );
};
