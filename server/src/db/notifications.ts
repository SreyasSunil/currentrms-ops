/**
 * Local notifications.
 *
 * Notifications are an *internal* table: they are written by the sync engine
 * and the rules engine and read by the dashboard. Nothing here is ever sent
 * to Current RMS — there is no outbound call in this module at all.
 */
import { run } from "./index.js";

export type NotificationType =
  | "rule_new_match"
  | "rule_no_longer_matching"
  | "sync_error"
  | "sync_success"
  | "info";

export interface NotificationEntry {
  type: NotificationType | string;
  title: string;
  body?: string | null;
  ruleId?: number | null;
  opportunityId?: number | null;
}

export function insertNotification(entry: NotificationEntry): number {
  const res = run(
    `INSERT INTO notifications (rule_id, opportunity_id, type, title, body, read, created_at)
     VALUES (?, ?, ?, ?, ?, 0, ?)`,
    [
      entry.ruleId ?? null,
      entry.opportunityId ?? null,
      entry.type,
      entry.title,
      entry.body ?? null,
      new Date().toISOString(),
    ],
  );
  return Number(res.lastInsertRowid);
}
