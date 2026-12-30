export function scoreRenderingAbortError(): Error {
  const error = new Error("Score rendering cancelled");
  error.name = "AbortError";
  return error;
}
