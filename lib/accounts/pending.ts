/**
 * Between turns but not finished: held, or about to be told to carry on. As
 * SQL, so the session list and a task's view say the same.
 */

export const MOVING_TEXT = "Moving to another Claude account";

export const pendingSql = (id: string): string =>
  `(EXISTS (SELECT 1 FROM session_accounts WHERE session_id = ${id}
       AND (hold_kind IS NOT NULL OR (moving = 1 AND EXISTS
         (SELECT 1 FROM chat_queue WHERE session_id = ${id}))))
     OR EXISTS (SELECT 1 FROM chat_queue WHERE session_id = ${id}
       AND id LIKE 'user-continue-%'))`;
