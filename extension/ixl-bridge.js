/* Isolated-world bridge between the extension service worker and the MAIN-world observer. */
(() => {
  const pending = new Map();

  function command(type, details = {}, timeoutMs = 5000) {
    const commandId = crypto.randomUUID();
    return new Promise((resolve, reject) => {
      const timeout = setTimeout(() => {
        pending.delete(commandId);
        reject(new Error("IXL observer did not respond"));
      }, timeoutMs);
      pending.set(commandId, { resolve, reject, timeout });
      window.postMessage({ source: "ixl-poc-bridge", type, commandId, ...details }, location.origin);
    });
  }

  window.addEventListener("message", (event) => {
    if (event.source !== window || event.origin !== location.origin) return;
    const message = event.data;
    if (!message || message.source !== "ixl-poc-observer" || typeof message.commandId !== "string") return;
    const waiter = pending.get(message.commandId);
    if (!waiter) return;
    pending.delete(message.commandId);
    clearTimeout(waiter.timeout);
    waiter.resolve(message);
  });

  chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
    if (!message || typeof message.type !== "string") return false;
    const respond = (promise, transform = (value) => value) => {
      promise.then((value) => sendResponse({ ok: true, ...transform(value) }))
        .catch((error) => sendResponse({ ok: false, error: error.message || "IXL bridge command failed" }));
      return true;
    };

    switch (message.type) {
      case "ixl-poc:ping":
        sendResponse({
          ok: true,
          url: location.href,
          analytics: /(?:^|\/)analytics(?:\/|$)/i.test(location.pathname),
        });
        return false;
      case "ixl-poc:get-captures":
        return respond(command("GET_CAPTURES", { activate: Boolean(message.activate) }), (result) => ({ captures: result.captures || [] }));
      case "ixl-poc:replay":
        return respond(command("REPLAY_CAPTURES", { captureIds: message.captureIds }, 45000), (result) => ({ replays: result.replays || [] }));
      case "ixl-poc:replay-templates":
        return respond(command("REPLAY_TEMPLATES", { templates: message.templates }, 180000), (result) => ({ replays: result.replays || [] }));
      case "ixl-poc:clear":
        return respond(command("CLEAR_CAPTURES"), () => ({}));
      default:
        return false;
    }
  });
})();
