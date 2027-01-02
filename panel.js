// Settings panel: a sheet docked to the right or bottom edge (panelDock). Radios set a setting to their
// value; checkboxes are section switches that set theirs to "on" / "off". The
// sliders preview while dragged and save on release.
(() => {
  "use strict";

  const panel = document.getElementById("settings");

  const radius = document.getElementById("radius");
  const radiusValue = document.getElementById("radius-value");
  const transparency = document.getElementById("transparency");
  const transparencyValue = document.getElementById("transparency-value");
  const blur = document.getElementById("blur");
  const blurValue = document.getElementById("blur-value");

  function showSurfaces(s) {
    radius.value = s.radius;
    radiusValue.textContent = s.radius === "0" ? "Brutalist" : `${s.radius}px`;
    transparency.value = s.transparency;
    transparencyValue.textContent = `${s.transparency}%`;
    blur.value = s.blur;
    // Nothing shows through opaque surfaces, so there is nothing to blur.
    blur.disabled = s.transparency === "0";
    blurValue.textContent = blur.disabled
      ? "Needs transparency"
      : `${s.blur}px`;
  }

  // Dragging only previews: saving each step would run into
  // chrome.storage.sync's write limits.
  panel.addEventListener("input", (e) => {
    if (e.target.type !== "range") return;
    const s = {
      radius: radius.value,
      transparency: transparency.value,
      blur: blur.value,
    };
    showSurfaces(s);
    Starp.applySurfaces(s);
  });

  function syncInputs(s) {
    showSurfaces(s);
    for (const input of panel.querySelectorAll("input[name]")) {
      if (input.type === "range") continue;
      // The background radios mark the scene on screen, even a shuffled one.
      const value =
        input.name === "background" ? Starp.background : s[input.name];
      input.checked =
        input.type === "checkbox" ? value === "on" : value === input.value;
    }
  }

  panel.addEventListener("change", (e) => {
    const input = e.target;
    if (input.type === "checkbox") {
      Starp.setSetting(input.name, input.checked ? "on" : "off");
      return;
    }
    if (input.type === "range") {
      Starp.setSetting(input.name, input.value);
      return;
    }
    if (input.type !== "radio") return;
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
    updateBackgroundOptions();
  });
  syncInputs(Starp.settings);
  updateBackgroundOptions();
})();
