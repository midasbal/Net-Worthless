// A turn for the page between two pieces of work (input and paint run), so planning a large wallet does not freeze it.
// `scheduler.yield` where the browser has it; otherwise a message, which unlike a nested timer is not held back 4 ms.
// A web worker would need a `worker-src` in the content security policy, which this app does not open.
export function yieldToBrowser(): Promise<void> {
  const scheduler = (globalThis as { readonly scheduler?: { readonly yield?: () => Promise<void> } }).scheduler;
  if (scheduler?.yield) return scheduler.yield();
  return new Promise((resolve) => {
    const channel = new MessageChannel();
    channel.port1.onmessage = () => {
      channel.port1.close();
      channel.port2.close();
      resolve();
    };
    channel.port2.postMessage(null);
  });
}
