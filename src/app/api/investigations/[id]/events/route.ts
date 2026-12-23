import { requireApiUserId } from "@/lib/auth-session";
import { toHttpErrorResponse } from "@/lib/services/errors";
import {
  getInvestigationReportForUser,
  subscribeInvestigationEvents,
} from "@/lib/services/investigation-pipeline-service";

export async function GET(
  request: Request,
  context: { params: Promise<{ id: string }> },
): Promise<Response> {
  try {
    const userId = await requireApiUserId();
    const { id } = await context.params;
    const encoder = new TextEncoder();
    const stream = new ReadableStream({
      start(controller) {
        let closed = false;
        let lastUpdatedAt = "";
        let heartbeat: ReturnType<typeof setInterval> | null = null;
        let unsubscribe = () => {};
        const send = (payload: unknown) => {
          if (closed) return;
          controller.enqueue(encoder.encode(`data: ${JSON.stringify(payload)}\n\n`));
        };

        const close = () => {
          if (closed) return;
          closed = true;
          unsubscribe();
          if (heartbeat) clearInterval(heartbeat);
          try { controller.close(); } catch { /* already closed */ }
        };
        const sendLatest = async () => {
          try {
            const latest = await getInvestigationReportForUser(userId, id);
            const stateVersion = `${latest.updatedAt}|${latest.status}|${latest.stage}`;
            if (stateVersion !== lastUpdatedAt) {
              lastUpdatedAt = stateVersion;
              const terminal = latest.status === "ANSWERED" || latest.status === "FAILED" || latest.status === "CANCELLED";
              send({ type: terminal ? latest.status.toLowerCase() : "progress", report: latest });
            }
            if (["ANSWERED", "FAILED", "CANCELLED"].includes(latest.status)) close();
          } catch {
            close();
          }
        };

        // Subscribe before replaying database state so a transition cannot fall
        // into the old read-then-subscribe gap. Polling also covers other workers.
        unsubscribe = subscribeInvestigationEvents(id, () => { void sendLatest(); });
        heartbeat = setInterval(() => { void sendLatest(); }, 2000);
        void sendLatest();

        request.signal.addEventListener("abort", () => {
          close();
        });
      },
    });

    return new Response(stream, {
      headers: {
        "Content-Type": "text/event-stream",
        "Cache-Control": "no-cache, no-transform",
        Connection: "keep-alive",
        "X-Accel-Buffering": "no",
      },
    });
  } catch (error) {
    return toHttpErrorResponse(error);
  }
}
