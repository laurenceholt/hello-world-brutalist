/* Runs only on the POC app origins declared in manifest.json. */
(() => {
  if (document.documentElement.dataset.ixlPocApp !== "v1") return;

  const post = (type, details = {}) => {
    window.postMessage({ source: "ixl-poc-extension", type, ...details }, location.origin);
  };
  const validRequestId = (value) => typeof value === "string" && /^[a-zA-Z0-9-]{8,80}$/.test(value);

  post("READY", { version: chrome.runtime.getManifest().version });

  window.addEventListener("message", (event) => {
    if (event.source !== window || event.origin !== location.origin) return;
    const message = event.data;
    if (!message || message.source !== "ixl-poc-app") return;

    if (message.type === "PING") {
      post("PONG", { requestId: message.requestId, version: chrome.runtime.getManifest().version });
      return;
    }
    if (message.type !== "GET_DATA" || !validRequestId(message.requestId)) return;

    chrome.runtime.sendMessage({
      type: "ixl-poc:get-data",
      requestId: message.requestId,
      studentName: "Indy",
    }).then((response) => {
      if (response?.accepted) post("GET_DATA_ACCEPTED", { requestId: message.requestId });
      else post("GET_DATA_RESULT", {
        requestId: message.requestId,
        result: { ok: false, error: { code: "REQUEST_REJECTED", message: response?.error || "The extension could not start the request." } },
      });
    }).catch((error) => {
      post("GET_DATA_RESULT", {
        requestId: message.requestId,
        result: { ok: false, error: { code: "EXTENSION_UNAVAILABLE", message: error.message || "The extension is unavailable." } },
      });
    });
  });

  chrome.runtime.onMessage.addListener((message) => {
    if (!message || !validRequestId(message.requestId)) return;
    if (message.type === "ixl-poc:progress") {
      post("PROGRESS", { requestId: message.requestId, state: message.state, message: message.message });
    }
    if (message.type === "ixl-poc:result") {
      post("GET_DATA_RESULT", { requestId: message.requestId, result: message.result });
    }
  });
})();
