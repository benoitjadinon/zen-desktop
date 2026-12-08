/* Any copyright is dedicated to the Public Domain.
   https://creativecommons.org/publicdomain/zero/1.0/ */

"use strict";

const { ZenLittleArc } = ChromeUtils.importESModule(
  "resource:///modules/zen/littlearc/ZenLittleArc.sys.mjs"
);

add_setup(async function () {
  await SpecialPowers.pushPrefEnv({
    set: [
      ["zen.little-arc.enabled", true],
      ["zen.workspaces.open-new-tab-if-last-unpinned-tab-is-closed", false],
    ],
  });
});

add_task(async function test_promote_little_arc_preserves_container_and_workspace() {
  const initialTabsCount = gBrowser.tabs.length;
  const activeWorkspace = gZenWorkspaces.getActiveWorkspace();
  ok(activeWorkspace, "There is an active workspace");

  // Open a Little Arc window with default container (userContextId 0)
  const littleWin = ZenLittleArc.open("https://example.com/source", {
    openerWindow: window,
    userContextId: 0,
    fromExternal: true,
  });

  await BrowserTestUtils.waitForEvent(littleWin, "load");
  await BrowserTestUtils.browserLoaded(littleWin.gBrowser.selectedBrowser);

  const sourceTab = littleWin.gBrowser.selectedTab;
  is(sourceTab.userContextId, 0, "Little Arc tab is in default container (userContextId 0)");
  ok(!sourceTab.hasAttribute("usercontextid"), "Default container has no usercontextid attribute");

  // Promote the Little Arc tab to the main window
  const targetWin = await ZenLittleArc.promote(littleWin);
  is(targetWin, window, "Promoted into the main window");

  const adoptedTab = gBrowser.selectedTab;
  ok(adoptedTab, "Adopted tab exists and is selected");

  // Verify container is preserved
  is(adoptedTab.userContextId, 0, "Promoted tab preserved default container (userContextId 0)");
  ok(!adoptedTab.hasAttribute("usercontextid"), "Promoted tab has no usercontextid attribute");

  // Verify DOM placement inside active workspace container
  const wsElement = gZenWorkspaces.activeWorkspaceElement;
  ok(
    wsElement?.tabsContainer?.contains(adoptedTab),
    "Promoted tab is inside the active workspace's tabsContainer"
  );

  // Verify selection and docshell activation
  is(gBrowser.selectedTab, adoptedTab, "Promoted tab is the selected tab");
  ok(adoptedTab.linkedBrowser.docShellIsActive, "Promoted tab's docshell is active");

  // Verify the tab is included in gBrowser.tabs
  ok(gBrowser.tabs.includes(adoptedTab), "Promoted tab is included in gBrowser.tabs");

  // Clean up
  await BrowserTestUtils.removeTab(adoptedTab);
  is(gBrowser.tabs.length, initialTabsCount, "Tab count restored to initial count");
});

add_task(async function test_little_arc_pin_toggles_and_prevents_blur_close() {
  const littleWin = ZenLittleArc.open("https://example.com/pin-test", {
    openerWindow: window,
    userContextId: 0,
    fromExternal: true,
  });

  await BrowserTestUtils.waitForEvent(littleWin, "load");
  await BrowserTestUtils.browserLoaded(littleWin.gBrowser.selectedBrowser);

  const pinButton = littleWin.document.getElementById("zen-little-arc-pin");
  ok(pinButton, "Pin button exists in Little Arc window");
  is(pinButton.getAttribute("state"), "notpinned", "Initial state is notpinned");
  ok(!pinButton.hasAttribute("pinned"), "Initial pin button does not have pinned attribute");
  is(littleWin.gZenLittleArcWindow?.isPinned, false, "Component reports isPinned as false initially");

  // Toggle pin on
  pinButton.click();
  is(pinButton.getAttribute("state"), "pinned", "State is pinned after click");
  ok(pinButton.hasAttribute("pinned"), "Button has pinned attribute after click");
  is(littleWin.gZenLittleArcWindow?.isPinned, true, "Component reports isPinned as true");

  // Trigger deactivate - should not close when pinned
  littleWin.gZenLittleArcWindow.on_deactivate();
  await new Promise(resolve => setTimeout(resolve, 50));
  ok(!littleWin.closed, "Little Arc window remains open on deactivate while pinned");

  // Toggle pin off
  pinButton.click();
  is(pinButton.getAttribute("state"), "notpinned", "State returns to notpinned after second click");
  ok(!pinButton.hasAttribute("pinned"), "Pinned attribute removed after second click");
  is(littleWin.gZenLittleArcWindow?.isPinned, false, "Component reports isPinned as false");

  // Clean up
  littleWin.close();
  await BrowserTestUtils.waitForEvent(littleWin, "unload");
});

add_task(async function test_promote_little_arc_persists_session_and_syncs_to_other_window() {
  const { TabStateFlusher } = ChromeUtils.importESModule(
    "moz-src:///browser/components/sessionstore/TabStateFlusher.sys.mjs"
  );

  const initialTabs = new Set(window.gBrowser.tabs);

  // Open a second synced Zen window first
  const win2 = await BrowserTestUtils.openNewBrowserWindow();
  await win2.gZenWorkspaces.promiseInitialized;

  // Focus the first window so promote targets it
  await SimpleTest.promiseFocus(window);

  const testUrl = "https://example.com/promoted-page";
  const littleWin = ZenLittleArc.open(testUrl, {
    openerWindow: window,
    userContextId: 0,
    fromExternal: true,
  });

  await BrowserTestUtils.waitForEvent(littleWin, "load");
  await BrowserTestUtils.browserLoaded(littleWin.gBrowser.selectedBrowser, false, testUrl);

  // Promote immediately without manually flushing first
  const targetWin = await ZenLittleArc.promote(littleWin);
  is(targetWin, window, "Promoted into the focused main window");

  const adoptedTab = window.gBrowser.selectedTab;
  await TestUtils.waitForCondition(
    () => adoptedTab.id && win2.gZenWindowSync.getItemFromWindow(win2, adoptedTab.id),
    "Promoted tab should get a sync id and mirror into win2"
  );

  // Flush session state and verify SessionStore has the promoted URL
  await TabStateFlusher.flush(adoptedTab.linkedBrowser);
  const state = JSON.parse(SessionStore.getTabState(adoptedTab));
  ok(
    state.entries.some(e => e.url === testUrl),
    "SessionStore state for promoted tab should contain the promoted URL"
  );
  is(state.zenSyncId, adoptedTab.id, "SessionStore state carries zenSyncId");
  is(state._zenIsActiveTab, true, "SessionStore state marks promoted tab active");

  // Focus win2 and select the mirrored tab
  const mirrorTab = win2.gZenWindowSync.getItemFromWindow(win2, adoptedTab.id);
  await SimpleTest.promiseFocus(win2);
  win2.gBrowser.selectedTab = mirrorTab;

  await TestUtils.waitForCondition(
    () => mirrorTab.linkedBrowser?.currentURI?.spec === testUrl,
    "Selecting the promoted tab in the second synced window should swap in the live page"
  );
  is(
    mirrorTab.linkedBrowser.currentURI?.spec,
    testUrl,
    "Mirrored tab in second window shows the promoted page, not about:blank"
  );

  // Verify subsequent navigation in the promoted tab is also recorded in SessionStore
  const secondUrl = "https://example.com/after-promote";
  const loaded = BrowserTestUtils.browserLoaded(mirrorTab.linkedBrowser, false, secondUrl);
  BrowserTestUtils.startLoadingURIString(mirrorTab.linkedBrowser, secondUrl);
  await loaded;
  await TabStateFlusher.flush(mirrorTab.linkedBrowser);
  const stateAfterNav = JSON.parse(SessionStore.getTabState(mirrorTab));
  ok(
    stateAfterNav.entries.some(e => e.url === secondUrl),
    "SessionStore state records subsequent navigation in promoted tab"
  );

  // Clean up
  await BrowserTestUtils.removeTab(mirrorTab);
  await BrowserTestUtils.closeWindow(win2);
  for (const tab of [...window.gBrowser.tabs]) {
    if (!initialTabs.has(tab) && !tab.closing) {
      await BrowserTestUtils.removeTab(tab);
    }
  }
});

add_task(async function test_promote_little_arc_via_space_picker() {
  const initialWorkspaceId = gZenWorkspaces.activeWorkspace;
  const targetSpace = await gZenWorkspaces.createAndSaveWorkspace("Little Arc Target");
  // Stay on the initial workspace before opening Little Arc
  await gZenWorkspaces.changeWorkspaceWithID(initialWorkspaceId);

  const testUrl = "https://example.com/space-picker-promote";
  const littleWin = ZenLittleArc.open(testUrl, {
    openerWindow: window,
    userContextId: 0,
    fromExternal: true,
  });

  await BrowserTestUtils.waitForEvent(littleWin, "load");
  await BrowserTestUtils.browserLoaded(littleWin.gBrowser.selectedBrowser, false, testUrl);

  const spacesButton = littleWin.document.getElementById("zen-little-arc-spaces-button");
  const spacesPopup = littleWin.document.getElementById("zen-little-arc-spaces-popup");
  ok(spacesButton, "Space picker button exists in Little Arc bar");
  ok(spacesPopup, "Space picker popup exists in Little Arc bar");

  // Populate and select targetSpace from the popup
  const popupshown = BrowserTestUtils.waitForPopupEvent(spacesPopup, "shown");
  spacesPopup.openPopup(spacesButton, "after_end", 0, 0, false, false);
  await popupshown;

  const targetItem = spacesPopup.querySelector(
    `menuitem[zen-workspace-id="${targetSpace.uuid}"]`
  );
  ok(targetItem, "Target space appears in Little Arc space picker popup");

  const closed = BrowserTestUtils.waitForEvent(littleWin, "unload");
  spacesPopup.activateItem(targetItem);
  await closed;

  await TestUtils.waitForCondition(
    () => gZenWorkspaces.activeWorkspace === targetSpace.uuid,
    "Main window switches to the chosen target space"
  );

  const adoptedTab = gBrowser.selectedTab;
  is(
    adoptedTab.getAttribute("zen-workspace-id"),
    targetSpace.uuid,
    "Promoted tab is assigned to the chosen space"
  );
  ok(
    gZenWorkspaces.workspaceElement(targetSpace.uuid)?.tabsContainer?.contains(adoptedTab),
    "Promoted tab is placed inside the chosen space's tabsContainer"
  );

  // Clean up
  await BrowserTestUtils.removeTab(adoptedTab);
  await gZenWorkspaces.changeWorkspaceWithID(initialWorkspaceId);
  await gZenWorkspaces.removeWorkspace(targetSpace.uuid);
});

add_task(async function test_little_arc_uses_space_routing_container_and_preselects_space() {
  const { gZenSpaceRoutingManager } = ChromeUtils.importESModule(
    "resource:///modules/zen/spacerouting/ZenSpaceRoutingManager.sys.mjs"
  );

  const initialWorkspaceId = gZenWorkspaces.activeWorkspace;
  const routedSpace = await gZenWorkspaces.createAndSaveWorkspace(
    "Routed Space",
    undefined,
    false,
    1
  );
  await gZenWorkspaces.changeWorkspaceWithID(initialWorkspaceId);

  const route = gZenSpaceRoutingManager.createNewRoute();
  route.reference = "example.com/routed-little-arc";
  route.matchType = "contains";
  route.openIn = routedSpace.uuid;
  gZenSpaceRoutingManager.updateRoute(route);

  try {
    const testUrl = "https://example.com/routed-little-arc";
    const littleWin = ZenLittleArc.open(testUrl, {
      openerWindow: window,
      userContextId: 0,
      fromExternal: true,
    });

    await BrowserTestUtils.waitForEvent(littleWin, "load");
    await BrowserTestUtils.browserLoaded(littleWin.gBrowser.selectedBrowser, false, testUrl);

    is(
      littleWin.gBrowser.selectedTab.userContextId,
      1,
      "Little Arc opens with the routed space's container (userContextId 1)"
    );

    // Space picker popup should preselect the routed space, not the initial active space
    const spacesButton = littleWin.document.getElementById("zen-little-arc-spaces-button");
    const spacesPopup = littleWin.document.getElementById("zen-little-arc-spaces-popup");
    const popupshown = BrowserTestUtils.waitForPopupEvent(spacesPopup, "shown");
    spacesPopup.openPopup(spacesButton, "after_end", 0, 0, false, false);
    await popupshown;

    const routedItem = spacesPopup.querySelector(
      `menuitem[zen-workspace-id="${routedSpace.uuid}"]`
    );
    is(
      routedItem?.getAttribute("checked"),
      "true",
      "Space picker preselects the routed space"
    );
    const popuphidden = BrowserTestUtils.waitForPopupEvent(spacesPopup, "hidden");
    spacesPopup.hidePopup();
    await popuphidden;

    // Clicking the main maximize/promote button should also promote into the routed space
    const closed = BrowserTestUtils.waitForEvent(littleWin, "unload");
    littleWin.document.getElementById("zen-little-arc-maximize").click();
    await closed;

    await TestUtils.waitForCondition(
      () => gZenWorkspaces.activeWorkspace === routedSpace.uuid,
      "Maximize button switches to the routed space"
    );

    const adoptedTab = gBrowser.selectedTab;
    is(
      adoptedTab.getAttribute("zen-workspace-id"),
      routedSpace.uuid,
      "Promoted tab lands in the routed space"
    );
    is(
      adoptedTab.userContextId,
      1,
      "Promoted tab preserves the routed space's container"
    );

    await BrowserTestUtils.removeTab(adoptedTab);
  } finally {
    gZenSpaceRoutingManager.removeRoute(route.id);
    await gZenWorkspaces.changeWorkspaceWithID(initialWorkspaceId);
    await gZenWorkspaces.removeWorkspace(routedSpace.uuid);
  }
});
