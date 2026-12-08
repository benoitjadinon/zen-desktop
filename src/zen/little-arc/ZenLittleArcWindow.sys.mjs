// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at http://mozilla.org/MPL/2.0/.

import { XPCOMUtils } from "resource://gre/modules/XPCOMUtils.sys.mjs";
import { ZenUIComponent } from "resource:///modules/zen/ui/ZenUIComponent.sys.mjs";

const lazy = {};

ChromeUtils.defineESModuleGetters(lazy, {
  ZenLittleArc: "resource:///modules/zen/littlearc/ZenLittleArc.sys.mjs",
});

XPCOMUtils.defineLazyPreferenceGetter(
  lazy,
  "closeOnBlur",
  "zen.little-arc.close-on-blur",
  true,
);

XPCOMUtils.defineLazyPreferenceGetter(
  lazy,
  "closeDelay",
  "zen.little-arc.close-delay",
  800
);

/**
 * Per-window part of the little arc. It does nothing in regular windows. In a
 * little window it adds the minimal chrome (close and maximize buttons) and
 * closes the window as soon as it loses focus.
 */
export class ZenLittleArcWindow extends ZenUIComponent {
  #pointerSeen = false;
  #leaving = false;
  #blurTimer = null;
  #title = null;
  #copyTimer = null;
  #pinButton = null;
  #pinned = false;

  init() {
    if (!lazy.ZenLittleArc.isLittleWindow(this.window)) {
      return;
    }
    this.window.gZenLittleArcWindow = this;
    this.#buildChrome();
    this.listenBrowserTabsProgress();
    this.addEventListener("activate");
    this.addEventListener("deactivate");
    this.addEventListener("TabAttrModified");
    this.addEventListener("keydown");
    this.addEventListener("mouseover", { capture: true });
    this.addEventListener("mousemove", { capture: true });
    this.window.focus();
  }

  uninit() {
    this.window.clearTimeout(this.#blurTimer);
    this.window.clearTimeout(this.#copyTimer);
    delete this.window.gZenLittleArcWindow;
  }

  #buildChrome() {
    const bar = this.window.MozXULElement.parseXULToFragment(`
      <hbox id="zen-little-arc-bar" align="center">
        <toolbarbutton id="zen-little-arc-close"
                       class="zen-little-arc-button"
                       data-l10n-id="zen-little-arc-close"/>
        <label id="zen-little-arc-title" flex="1" crop="end"/>
        <toolbarbutton id="zen-little-arc-pin"
                       class="zen-little-arc-button"
                       state="notpinned"
                       data-l10n-id="zen-little-arc-pin"/>
        <toolbarbutton id="zen-little-arc-copy"
                       class="zen-little-arc-button"
                       data-l10n-id="zen-little-arc-copy"/>
        <toolbarbutton id="zen-little-arc-spaces-button"
                       class="zen-little-arc-button"
                       type="menu"
                       data-l10n-id="zen-little-arc-choose-space">
          <menupopup id="zen-little-arc-spaces-popup"
                     position="bottomright topright"/>
        </toolbarbutton>
        <toolbarbutton id="zen-little-arc-maximize"
                       class="zen-little-arc-button"
                       data-l10n-id="zen-little-arc-maximize"/>
      </hbox>
    `).firstElementChild;
    bar
      .querySelector("#zen-little-arc-close")
      .addEventListener("command", () => this.close());
    bar
      .querySelector("#zen-little-arc-pin")
      .addEventListener("command", () => this.togglePin());
    bar
      .querySelector("#zen-little-arc-maximize")
      .addEventListener("command", () => this.maximize());
    bar
      .querySelector("#zen-little-arc-copy")
      .addEventListener("command", () => this.copyLink());
    const spacesPopup = bar.querySelector("#zen-little-arc-spaces-popup");
    spacesPopup.addEventListener("popupshowing", () =>
      this.#fillSpacesPopup(spacesPopup),
    );
    spacesPopup.addEventListener("command", event => {
      const spaceId = event.target.getAttribute("zen-workspace-id");
      if (spaceId) {
        this.maximize(spaceId);
      }
    });
    this.#title = bar.querySelector("#zen-little-arc-title");
    this.#pinButton = bar.querySelector("#zen-little-arc-pin");
    this.document.getElementById("zen-main-app-wrapper").prepend(bar);
  }

  get isPinned() {
    return this.#pinned;
  }

  togglePin(forceState) {
    this.#pinned = typeof forceState === "boolean" ? forceState : !this.#pinned;
    if (this.#pinButton) {
      this.#pinButton.setAttribute("state", this.#pinned ? "pinned" : "notpinned");
      this.#pinButton.toggleAttribute("pinned", this.#pinned);
      this.#pinButton.setAttribute(
        "data-l10n-id",
        this.#pinned ? "zen-little-arc-unpin" : "zen-little-arc-pin"
      );
    }
    if (this.#pinned) {
      this.window.clearTimeout(this.#blurTimer);
      this.#blurTimer = null;
    }
    return this.#pinned;
  }

  #updateTitle() {
    const spec = this.window.gBrowser.selectedBrowser.currentURI?.spec ?? "";
    // The scheme only adds noise; the full address stays in the tooltip.
    this.#title.value = spec.replace(/^https?:\/\//, "").replace(/\/$/, "");
    this.#title.tooltipText = spec;
  }

  copyLink() {
    const spec = this.window.gBrowser.selectedBrowser.currentURI?.spec;
    if (!spec) {
      return;
    }
    Cc["@mozilla.org/widget/clipboardhelper;1"]
      .getService(Ci.nsIClipboardHelper)
      .copyString(spec);
    const button = this.document.getElementById("zen-little-arc-copy");
    button.setAttribute("copied", "true");
    this.window.clearTimeout(this.#copyTimer);
    this.#copyTimer = this.window.setTimeout(
      () => button.removeAttribute("copied"),
      1200,
    );
  }

  get #targetSpaceId() {
    return this.window._zenLittleArcTargetSpaceId || null;
  }

  #fillSpacesPopup(aPopup) {
    const { active, spaces } = lazy.ZenLittleArc.getSpaces();
    const selectedId = this.#targetSpaceId ?? active?.uuid;
    aPopup.replaceChildren();
    for (const space of spaces) {
      const item = this.document.createXULElement("menuitem");
      item.setAttribute("zen-workspace-id", space.uuid);
      const isSvg = space.icon?.endsWith(".svg");
      item.setAttribute(
        "label",
        space.icon && !isSvg ? `${space.icon}  ${space.name}` : space.name,
      );
      if (isSvg) {
        item.classList.add("menuitem-iconic");
        item.setAttribute("image", space.icon);
      }
      if (space.uuid === selectedId) {
        item.setAttribute("type", "radio");
        item.setAttribute("checked", "true");
      }
      aPopup.appendChild(item);
    }
  }

  close() {
    this.#leaving = true;
    this.window.BrowserCommands.tryToCloseWindow();
    // The page may have vetoed the close, in which case we stay.
    this.#leaving = false;
  }

  async maximize(spaceId = null) {
    if (this.#leaving) {
      return;
    }
    this.#leaving = true;
    const target = await lazy.ZenLittleArc.promote(this.window, {
      spaceId: spaceId ?? this.#targetSpaceId,
    });
    if (!target) {
      this.#leaving = false;
      return;
    }
    // The tab has been moved out, which normally closes this window by itself.
    if (!this.window.closed) {
      this.window.close();
    }
  }

  onLocationChange(aBrowser, aWebProgress) {
    if (
      aWebProgress.isTopLevel &&
      aBrowser == this.window.gBrowser.selectedBrowser
    ) {
      this.#updateTitle();
    }
  }

  on_TabAttrModified() {
    this.#updateTitle();
  }

  on_keydown(event) {
    if (event.key == "Escape" && !event.defaultPrevented) {
      this.close();
    }
  }

  on_mouseover() {
    this.#pointerSeen = true;
  }

  on_mousemove() {
    this.#pointerSeen = true;
  }

  on_activate() {
    this.window.clearTimeout(this.#blurTimer);
  }

  on_deactivate() {
    // Only start closing once the pointer has been over the window, so that a
    // window the user never got to (or that was opened out of reach) stays.
    if (!this.#pointerSeen || this.#leaving || !lazy.closeOnBlur || this.#pinned) {
      return;
    }
    this.window.clearTimeout(this.#blurTimer);
    this.#blurTimer = this.window.setTimeout(
      () => this.#closeIfStillBlurred(),
      lazy.closeDelay,
    );
  }

  #closeIfStillBlurred() {
    const win = this.window;
    if (win.closed || this.#leaving || this.#pinned) {
      return;
    }
    const active = Services.focus.activeWindow;
    if (
      active == win ||
      active?.opener == win ||
      win.windowUtils.isInModalState() ||
      win.document.querySelector("panel[panelopen], menupopup[state='open']")
    ) {
      return;
    }
    this.close();
  }
}
