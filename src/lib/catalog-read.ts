type ReadError = { code?: string; message?: string };
type ReadResult<T> = { data: T | null; error: ReadError | null; status?: number };
type ReadOptions = { attempts?: number; timeoutMs?: number; retryDelayMs?: number };

// Only catalog SELECTs use this helper. Payment and inventory mutations must
// retain their own request-ID/recovery rules rather than being retried here.
export async function retryCatalogRead<T>(read: (signal: AbortSignal) => PromiseLike<ReadResult<T>>, options: ReadOptions = {}): Promise<ReadResult<T>> {
  const attempts = options.attempts ?? 3;
  let result: ReadResult<T> = { data: null, error: { code: "FETCH_ERROR", message: "The catalog could not be loaded." }, status: 0 };
  for (let attempt = 0; attempt < attempts; attempt++) {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), options.timeoutMs ?? 10000);
    try { result = await read(controller.signal); }
    catch { result = { data: null, error: { code: "FETCH_ERROR", message: "The catalog request could not finish." }, status: 0 }; }
    finally { clearTimeout(timeout); }
    const transient = result.status === 0 || result.status === 429 || (result.status ?? 0) >= 500 || ["25P02", "57014", "PGRST000", "PGRST001", "PGRST002", "PGRST003", "FETCH_ERROR"].includes(result.error?.code ?? "");
    if (!result.error || !transient || attempt === attempts - 1) return result;
    await new Promise(resolve => setTimeout(resolve, (options.retryDelayMs ?? 400) * (attempt + 1)));
  }
  return result;
}
