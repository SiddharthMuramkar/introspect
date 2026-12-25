/**
 * Stops the guest Tutor turns that a completed transfer ended, when they run in this process.
 * The transfer already fenced them in the database, so this only saves model spend. It never
 * throws: signing in must work even if the engine cannot load.
 */
export async function stopTransferredGuestTurns(stoppedTurnIds: readonly string[]): Promise<void> {
  if (stoppedTurnIds.length === 0) return;
  try {
    const { abortActiveTurnInProcess } = await import('@/lib/ai/tutor-turn-engine');
    for (const turnId of stoppedTurnIds) abortActiveTurnInProcess(turnId);
  } catch {
    // Best effort: the database fence already blocks every late write.
  }
}
