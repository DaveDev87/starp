// Settings panel: appearance, icon size, shortcut style.
(() => {
  "use strict";

  const panel = document.getElementById("settings");
  const hint = document.getElementById("preview-hint");
  const allowBtn = document.getElementById("preview-allow");
  const PREVIEW_PERM = { origins: ["<all_urls>"] };

  function syncRadios(s) {
    for (const input of panel.querySelectorAll("input[type=radio]")) {
      input.checked = s[input.name] === input.value;
    }
  }

  // Page previews need host access so the background worker can capture
  // favorite pages. It's an optional permission, requested only for this style.
  async function updateHint() {
    const { favStyle, tileStyle } = Starp.settings;
    if (favStyle !== "preview" && tileStyle !== "preview") {
      hint.hidden = true;
      return;
    }
    hint.hidden = false;
    if (!Starp.hasChrome) {
      allowBtn.hidden = true;
      return;
    }
    const granted = await chrome.permissions
      .contains(PREVIEW_PERM)
      .catch(() => false);
    hint.querySelector("span").textContent = granted
      ? "Previews are captured when you visit each favorite."
      : "Allow site access to capture page previews.";
    allowBtn.hidden = granted;
  }

  function requestPreviewAccess() {
    if (!Starp.hasChrome) return;
    // Must run synchronously inside the user gesture.
    chrome.permissions
      .request(PREVIEW_PERM)
      .catch(() => false)
      .then(updateHint);
  }

  panel.addEventListener("change", (e) => {
    const input = e.target;
    if (input.type !== "radio") return;
    if (input.value === "preview") requestPreviewAccess();
    Starp.setSetting(input.name, input.value);
  });

  allowBtn.addEventListener("click", requestPreviewAccess);

  Starp.onSettings((s) => {
    syncRadios(s);
    updateHint();
  });
  syncRadios(Starp.settings);
  updateHint();
})();
