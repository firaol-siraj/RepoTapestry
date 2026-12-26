/**
 * Tracks monotonic request IDs and AbortControllers so superseded or aborted
 * requests never clear the loading state or overwrite results of newer requests.
 */
export class RequestRaceGuard {
  private currentId = 0;
  private controller: AbortController | null = null;
  private disposed = false;

  begin(): { requestId: number; signal: AbortSignal } {
    this.controller?.abort();
    const controller = new AbortController();
    this.controller = controller;
    this.currentId += 1;
    return { requestId: this.currentId, signal: controller.signal };
  }

  isLatest(requestId: number): boolean {
    return !this.disposed && requestId === this.currentId;
  }

  abortCurrent(): void {
    this.controller?.abort();
    this.controller = null;
    this.currentId += 1;
  }

  dispose(): void {
    this.disposed = true;
    this.abortCurrent();
  }
}
