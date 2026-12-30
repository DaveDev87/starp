// Settings panel: a sheet docked to the right or bottom edge (panelDock). Radios set a setting to their
// value; checkboxes are section switches that set theirs to "on" / "off".
(() => {
  "use strict";

  const panel = document.getElementById("settings");
  const hint = document.getElementById("preview-hint");
  const allowBtn = document.getElementById("preview-allow");
  const PREVIEW_PERM = { origins: ["<all_urls>"] };

  function syncInputs(s) {
    for (const input of panel.querySelectorAll("input[name]")) {
      // The background radios mark the scene on screen, even a shuffled one.
      const value =
        input.name === "background" ? Starp.background : s[input.name];
      input.checked =
        input.type === "checkbox" ? value === "on" : value === input.value;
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
    if (input.type === "checkbox") {
      Starp.setSetting(input.name, input.checked ? "on" : "off");
      return;
    }
    if (input.type !== "radio") return;
    if (input.value === "preview") requestPreviewAccess();
    // No image on this device yet: pick one first; choosing it switches over.
    if (input.name === "background" && input.value === "image") {
      if (Starp.bgImage?.has !== true) {
        syncInputs(Starp.settings);
        pickImage();
        return;
      }
    }
    Starp.setSetting(input.name, input.value);
  });

  allowBtn.addEventListener("click", requestPreviewAccess);

  // ---- Custom background image ----
  const imageHint = document.getElementById("bg-image-hint");
  const imageNote = imageHint.querySelector("span");
  const imageFile = document.getElementById("bg-image-file");
  const IMAGE_NOTE = imageNote.textContent;

  function pickImage() {
    imageNote.textContent = IMAGE_NOTE;
    imageFile.value = "";
    imageFile.click();
  }

  imageFile.addEventListener("change", async () => {
    const file = imageFile.files[0];
    if (!file || !Starp.bgImage) return;
    try {
      await Starp.bgImage.set(file);
    } catch {
      imageHint.hidden = false;
      imageNote.textContent = "That image couldn't be read. Try another file.";
    }
  });
  document.getElementById("bg-image-pick").addEventListener("click", pickImage);

  const paletteGroup = document.getElementById("bg-palette");

  // The image note shows only with an image. The colors apply to the drawn
  // scenes and to the "palette" theme, so they hide when neither is in use.
  function updateBackgroundOptions() {
    const isImage = Starp.background === "image";
    imageHint.hidden = !isImage;
    paletteGroup.hidden = isImage && Starp.settings.theme !== "palette";
  }

  Starp.onSettings((s) => {
    syncInputs(s);
    updateHint();
    updateBackgroundOptions();
  });
  syncInputs(Starp.settings);
  updateHint();
  updateBackgroundOptions();
})();
