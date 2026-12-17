import fs from "node:fs";
import path from "node:path";
import { expect, test, type Page } from "@playwright/test";

const DOCS_SCREENSHOT_DIR = path.resolve(process.cwd(), "docs/screenshots");
const UPDATE_SCREENSHOTS = process.env.UPDATE_SCREENSHOTS === "1";
const ARTIFACT_SCREENSHOT_DIR = process.env.ARTIFACT_SCREENSHOT_DIR?.trim() || "";

function ensureDir(dir: string) {
  fs.mkdirSync(dir, { recursive: true });
}

async function saveScreenshot(page: Page, filename: string) {
  if (!UPDATE_SCREENSHOTS && !ARTIFACT_SCREENSHOT_DIR) return;

  if (UPDATE_SCREENSHOTS) {
    ensureDir(DOCS_SCREENSHOT_DIR);
    const docsPath = path.join(DOCS_SCREENSHOT_DIR, filename);
    await page.screenshot({ path: docsPath, fullPage: false });

    if (ARTIFACT_SCREENSHOT_DIR) {
      ensureDir(ARTIFACT_SCREENSHOT_DIR);
      fs.copyFileSync(docsPath, path.join(ARTIFACT_SCREENSHOT_DIR, filename));
    }
    return;
  }

  ensureDir(ARTIFACT_SCREENSHOT_DIR);
  await page.screenshot({
    path: path.join(ARTIFACT_SCREENSHOT_DIR, filename),
    fullPage: false,
  });
}

async function waitForCanvasReady(page: Page) {
  await page.waitForTimeout(350);
  await page.evaluate(
    () =>
      new Promise<void>((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
      ),
  );
}

async function dismissQuickStartIfOpen(page: Page) {
  const dismissBtn = page.getByRole("button", { name: "Dismiss Quick-Start Tour" });
  if (await dismissBtn.isVisible().catch(() => false)) {
    await dismissBtn.click();
    await expect(dismissBtn).toBeHidden();
    await waitForCanvasReady(page);
  }
}

test.describe("pStash Workbench E2E & Visual Verification", () => {
  const consoleErrors: string[] = [];
  const pageErrors: string[] = [];

  test.beforeEach(async ({ page }) => {
    consoleErrors.length = 0;
    pageErrors.length = 0;

    page.on("console", (msg) => {
      if (msg.type() === "error") {
        consoleErrors.push(msg.text());
      }
    });
    page.on("pageerror", (err) => {
      pageErrors.push(err.message);
    });

    // Clear persisted state so every test starts cleanly in Dark Mode on pET28a-eGFP
    await page.addInitScript(() => {
      window.localStorage.removeItem("pstash.workbench.v1");
      window.localStorage.removeItem("pstash.prefs.v1");
    });

    await page.goto("/", { waitUntil: "networkidle" });
    await waitForCanvasReady(page);
  });

  test.afterEach(async () => {
    expect(pageErrors, `Uncaught page errors:\n${pageErrors.join("\n")}`).toEqual([]);
    expect(consoleErrors, `Console errors:\n${consoleErrors.join("\n")}`).toEqual([]);
  });

  test("1. Startup Dark Mode, Split View, Construct Switching, Light Mode & View Modes", async ({
    page,
  }) => {
    await dismissQuickStartIfOpen(page);

    // Verify Dark Mode startup showing pET28a-eGFP in synchronized Split View
    await expect(page.getByRole("tablist", { name: "Open constructs" })).toBeVisible();
    await expect(page.getByRole("tab", { name: /pET28a-eGFP/ })).toHaveAttribute(
      "aria-selected",
      "true",
    );

    // Left Sidebar Vault, Center Split View (2 canvases: Circular Map + Sequence), Right Inspector
    await expect(page.getByRole("tab", { name: /Vault/ })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    await expect(page.getByRole("tablist", { name: "Inspector panels" })).toBeVisible();
    const canvases = page.locator("main canvas");
    await expect(canvases).toHaveCount(2);

    // Verify Dark Mode background color
    const rootBg = await page
      .locator("#root > div")
      .first()
      .evaluate((el) => getComputedStyle(el).backgroundColor);
    expect(rootBg).toBe("rgb(11, 13, 18)");

    // Select a feature (eGFP) in Right Inspector to light up the Selection HUD for dark-mode screenshot
    const featuresSearch = page.getByPlaceholder("Filter features by name, type, or note...");
    await expect(featuresSearch).toBeVisible();
    await page.locator("aside").last().getByText("eGFP", { exact: true }).first().click();
    await waitForCanvasReady(page);

    // Verify Selection HUD shows bp range, GC%, and AA readout
    const footer = page.locator("main footer");
    await expect(footer).toContainText("bp");
    await expect(footer).toContainText("GC");
    await expect(footer).toContainText("aa");

    // Capture Screenshot 1: workbench-dark.png
    await saveScreenshot(page, "workbench-dark.png");

    // Toggle Light Mode and capture Screenshot 2: workbench-light.png
    await page.getByRole("button", { name: "Switch to Light Mode" }).click();
    await waitForCanvasReady(page);
    const lightBg = await page
      .locator("#root > div")
      .first()
      .evaluate((el) => getComputedStyle(el).backgroundColor);
    expect(lightBg).toBe("rgb(255, 255, 255)");
    await saveScreenshot(page, "workbench-light.png");

    // Toggle back to Dark Mode
    await page.getByRole("button", { name: "Switch to Dark Mode" }).click();
    await waitForCanvasReady(page);
    const darkAgainBg = await page
      .locator("#root > div")
      .first()
      .evaluate((el) => getComputedStyle(el).backgroundColor);
    expect(darkAgainBg).toBe("rgb(11, 13, 18)");

    // Switch between pET28a-eGFP, pUC19, and pX330-Cas9 via Left Vault
    const leftAside = page.locator("aside[aria-label='Workspace sidebar']");
    await leftAside.getByText("pUC19", { exact: true }).first().click();
    await expect(page.getByRole("tab", { name: /pUC19/ })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    await waitForCanvasReady(page);

    await leftAside.getByText("pX330-Cas9", { exact: true }).first().click();
    await expect(page.getByRole("tab", { name: /pX330-Cas9/ })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    await waitForCanvasReady(page);

    await leftAside.getByText("pET28a-eGFP", { exact: true }).first().click();
    await expect(page.getByRole("tab", { name: /pET28a-eGFP/ })).toHaveAttribute(
      "aria-selected",
      "true",
    );

    // Toggle Map / Split / Sequence & Circular / Linear views
    const viewGroup = page.getByRole("group", { name: "Workbench layout view" });
    await viewGroup.getByRole("button", { name: "Map", exact: true }).click();
    await waitForCanvasReady(page);
    await expect(page.locator("main canvas")).toHaveCount(1);

    await page.getByRole("button", { name: "Linear Map" }).click();
    await waitForCanvasReady(page);
    await expect(page.locator("main canvas")).toHaveCount(1);

    await page.getByRole("button", { name: "Circular Map" }).click();
    await waitForCanvasReady(page);

    await viewGroup.getByRole("button", { name: "Sequence", exact: true }).click();
    await waitForCanvasReady(page);
    await expect(page.locator("main canvas")).toHaveCount(1);

    await viewGroup.getByRole("button", { name: "Split", exact: true }).click();
    await waitForCanvasReady(page);
    await expect(page.locator("main canvas")).toHaveCount(2);
  });

  test("2. Selection & Live Selection HUD (bp range, GC%, Q5 Tm, AA readout)", async ({
    page,
  }) => {
    await dismissQuickStartIfOpen(page);

    // Open Bio REPL briefly to select an exact 24 bp primer-sized coding region for Q5 Tm + AA readout
    await page.getByRole("button", { name: "Toggle Bio Console & Shell" }).click();
    const replInput = page.getByRole("textbox", { name: "Bio REPL command input" });
    await expect(replInput).toBeVisible();
    await replInput.fill("select 5131..5154");
    await replInput.press("Enter");
    await waitForCanvasReady(page);

    // Close REPL so HUD is clearly checked
    await page.getByRole("button", { name: "Close Bio Console" }).click();

    const hud = page.locator("main footer");
    await expect(hud).toContainText("24 bp");
    await expect(hud).toContainText("(5,131..5,154)");
    await expect(hud).toContainText("GC");
    await expect(hud).toContainText("Q5 Tm");
    await expect(hud).toContainText("°C");
    await expect(hud).toContainText("8 aa");
    await expect(hud).toContainText("(Frame +1)");

    // Clear selection via X button and verify idle status bar returns
    await page.getByRole("button", { name: "Clear selection" }).click();
    await expect(hud).toContainText("pET28a-eGFP");
    await expect(hud).toContainText("6,052 bp");
  });

  test("3. Cloning Wizards: Golden Gate (Potapov + Overhang Backspace + Assemble + Undo/Redo), PCR/SDM (Y66H), Batch Combinatorial", async ({
    page,
  }) => {
    await dismissQuickStartIfOpen(page);

    // Open Cloning Studio (defaults to Golden Gate)
    await page.getByRole("button", { name: "Clone", exact: true }).click();
    const dialog = page.getByRole("dialog", { name: /In-Silico Cloning & Assembly Studio/ });
    await expect(dialog).toBeVisible();

    // Verify Golden Gate tab is active with Potapov fidelity score & heatmap + domestication + Copy CLI bar
    await expect(dialog.getByText("Assembly Fidelity")).toBeVisible();
    await expect(dialog.getByText(/Automatic Silent Domestication/)).toBeVisible();
    await expect(dialog.getByText("5' OH")).toBeVisible();
    await expect(dialog.getByRole("button", { name: /Copy CLI/ })).toBeVisible();

    // Verify Potapov fidelity percentage is rendered
    const fidelityCard = dialog.locator("text=Assembly Fidelity").locator("..");
    await expect(fidelityCard).toContainText("%");

    // Capture Screenshot 3: golden-gate-wizard.png
    await waitForCanvasReady(page);
    await saveScreenshot(page, "golden-gate-wizard.png");

    // Verify Golden Gate overhang Backspace editing doesn't snap back!
    const oh1Input = dialog.getByLabel(/Junction 1 overhang/);
    await expect(oh1Input).toBeVisible();
    const initialOh = await oh1Input.inputValue();
    expect(initialOh.length).toBe(4);

    await oh1Input.click();
    await oh1Input.evaluate((el: HTMLInputElement) => {
      el.setSelectionRange(el.value.length, el.value.length);
    });
    await oh1Input.press("Backspace");
    await oh1Input.press("Backspace");
    await expect(oh1Input).toHaveValue(initialOh.slice(0, 2));
    await expect(dialog.getByText(/Incomplete overhang/)).toBeVisible();
    const assembleBtn = dialog.getByRole("button", { name: /Assemble & Open Construct/ });
    await expect(assembleBtn).toBeDisabled();

    // Type replacement bases cleanly and verify it stays 4 bp
    await oh1Input.pressSequentially(initialOh.slice(2, 4));
    await expect(oh1Input).toHaveValue(initialOh);
    await expect(assembleBtn).toBeEnabled();

    // Click Optimize Overhangs button to verify interactive Potapov solver
    await dialog.getByRole("button", { name: /Optimize Overhangs/ }).click();
    await waitForCanvasReady(page);

    // Switch to PCR & SDM Wizard and test Y66H on eGFP
    await dialog.getByRole("tab", { name: /PCR & SDM/ }).click();
    await dialog.getByRole("button", { name: /Site-Directed Mutagenesis/ }).click();
    await waitForCanvasReady(page);

    const aaInput = dialog.locator('input[placeholder*="Y66H"], input[value="Y66H"]').first();
    if (await aaInput.isVisible()) {
      await aaInput.fill("Y66H");
    }
    await expect(dialog).toContainText(/Y66H|Tyr66|His66/i);
    await expect(dialog.getByText(/Primer|Oligo|Tm/i).first()).toBeVisible();

    // Switch to Batch Combinatorial Wizard
    await dialog.getByRole("tab", { name: /Combinatorial Batch/ }).click();
    await waitForCanvasReady(page);
    await expect(dialog).toContainText(/96-Well|Plate|Combinatorial|Constructs/i);
    await expect(dialog.getByRole("button", { name: /Copy CLI/ })).toBeVisible();

    // Switch back to Golden Gate and commit assembly to create a new construct tab!
    await dialog.getByRole("tab", { name: /Golden Gate/ }).click();
    await waitForCanvasReady(page);
    const tabsBefore = await page
      .getByRole("tablist", { name: "Open constructs" })
      .getByRole("tab")
      .count();
    await dialog.getByRole("button", { name: /Assemble & Open Construct/ }).click();
    await expect(dialog).toBeHidden();
    await waitForCanvasReady(page);

    const openTabs = page.getByRole("tablist", { name: "Open constructs" }).getByRole("tab");
    await expect(openTabs).toHaveCount(tabsBefore + 1);
    const assembledTab = openTabs.last();
    await expect(assembledTab).toHaveAttribute("aria-selected", "true");

    // Verify Undo / Redo on construct edit (Set Origin on pET28a-eGFP)
    await page.getByRole("tab", { name: /^pET28a-eGFP(\s|$)/ }).click();
    await waitForCanvasReady(page);
    await page.locator("aside").last().getByText("eGFP", { exact: true }).first().click();
    await waitForCanvasReady(page);

    const undoBtn = page.locator("header button[aria-label^='Undo']");
    const redoBtn = page.locator("header button[aria-label^='Redo']");
    await expect(undoBtn).toBeDisabled();

    await page.locator("main footer").getByRole("button", { name: "Set Origin" }).click();
    await waitForCanvasReady(page);
    await expect(undoBtn).toBeEnabled();

    await undoBtn.click();
    await waitForCanvasReady(page);
    await expect(redoBtn).toBeEnabled();

    await redoBtn.click();
    await waitForCanvasReady(page);
    await expect(undoBtn).toBeEnabled();
  });

  test("4. Right Inspector Panels: Features, Enzymes, Verification (Y66H Sanger), CRISPR, Codon Opt, Agarose Gel, History", async ({
    page,
  }) => {
    await dismissQuickStartIfOpen(page);

    const inspectorTabs = page.getByRole("tablist", { name: "Inspector panels" });
    const rightAside = page.locator("aside").last();

    // 4a. Features Auto-Annotate
    await inspectorTabs.getByRole("tab", { name: /Feat/ }).click();
    await rightAside.getByRole("button", { name: /Auto-Annotate/ }).click();
    await expect(rightAside).toContainText(/Added|already annotated/i);

    // 4b. Enzymes methylation toggles (Dam / Dcm / CpG)
    await inspectorTabs.getByRole("tab", { name: /Enz/ }).click();
    await expect(rightAside.getByText("Restriction Enzymes")).toBeVisible();
    const damCheckbox = rightAside.getByRole("checkbox", { name: "Dam" });
    const cpgCheckbox = rightAside.getByRole("checkbox", { name: "CpG" });
    await expect(damCheckbox).toBeVisible();
    const initialDam = await damCheckbox.isChecked();
    await damCheckbox.click();
    expect(await damCheckbox.isChecked()).toBe(!initialDam);
    await cpgCheckbox.click();
    await damCheckbox.click(); // restore

    // 4c. Verification Panel: Click Demo Sanger (w/ Y66H) -> verify MISMATCHES verdict + ChromatogramCanvas
    await inspectorTabs.getByRole("tab", { name: /Verify/ }).click();
    await expect(rightAside.getByText("Sequence Verification")).toBeVisible();
    await rightAside.getByRole("button", { name: /Demo Sanger \(w\/ Y66H\)/ }).click();
    await waitForCanvasReady(page);

    await expect(rightAside.getByText("MISMATCHES", { exact: true })).toBeVisible();
    await expect(rightAside.getByText("Variant Impact Table")).toBeVisible();
    // Authentic eGFP (MVSKG... with Val2 insertion) calls chromophore Tyr->His as Y67H (WT GFP numbering: Y66H)
    const chromophoreRow = rightAside.getByRole("button", {
      name: /Missense.*Y(66|67)H/,
    });
    await expect(chromophoreRow).toBeVisible();
    const chromCanvas = rightAside.locator("canvas");
    await expect(chromCanvas).toHaveCount(1);

    // Attach verification to construct and jump to chromophore mismatch so Map ring, Sequence & Chromatogram all highlight it!
    await rightAside.getByRole("button", { name: /Attach Verification/ }).click();
    await chromophoreRow.click();
    await waitForCanvasReady(page);

    // Capture Screenshot 4: verification-gel.png (shows Sanger Y66H/Y67H MISMATCHES + ChromatogramCanvas + Map Verification Ring)
    await saveScreenshot(page, "verification-gel.png");

    // 4d. CRISPR Panel: verify ranked SpCas9 guides w/ Doench score
    await inspectorTabs.getByRole("tab", { name: /CRISPR/ }).click();
    await expect(rightAside.getByText("CRISPR gRNA Designer")).toBeVisible();
    await expect(rightAside.getByText("Doench RS2 On-Target").first()).toBeVisible();
    await expect(rightAside.getByText("#1", { exact: true }).first()).toBeVisible();
    await waitForCanvasReady(page);
    await saveScreenshot(page, "crispr-designer.png");

    // 4e. Codon Optimizer
    await inspectorTabs.getByRole("tab", { name: /Codon/ }).click();
    await expect(rightAside.getByText("Codon Optimization", { exact: true })).toBeVisible();
    await rightAside.getByRole("button", { name: /Optimize Codons/ }).click();
    await expect(rightAside.getByText("100% Protein Identity Verified")).toBeVisible();

    // 4f. Agarose Gel (AgaroseGelCanvas)
    await inspectorTabs.getByRole("tab", { name: /Gel/ }).click();
    await expect(rightAside.getByText("Agarose Gel", { exact: true })).toBeVisible();
    await expect(rightAside.locator("canvas:visible")).toHaveCount(1);
    await waitForCanvasReady(page);
    await saveScreenshot(page, "agarose-gel.png");

    // 4g. History DAG (tab renamed to History)
    await inspectorTabs.getByRole("tab", { name: /History/ }).click();
    await expect(rightAside.getByText("Cloning History & Provenance")).toBeVisible();
    await expect(rightAside.locator("svg").first()).toBeVisible();
  });

  test("5. Cmd+K Palette, PyMOL Bio REPL, Mini-ELN Lab Notes Pill, Settings MCP Modal & 3-Step Migration Wizard", async ({
    page,
  }) => {
    await dismissQuickStartIfOpen(page);

    // 5a. Cmd+K Command Palette
    await page.keyboard.press("ControlOrMeta+k");
    const paletteInput = page.getByRole("combobox", {
      name: /Search commands, constructs, features, DNA motifs/,
    });
    await expect(paletteInput).toBeVisible();
    await paletteInput.fill("goto 1420");
    await expect(page.getByText(/1,420/)).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(paletteInput).toBeHidden();

    // 5b. PyMOL Bio REPL Drawer: run `inspect` and `digest EcoRI HindIII`
    await page.getByRole("button", { name: "Toggle Bio Console & Shell" }).click();
    const replInput = page.getByRole("textbox", { name: "Bio REPL command input" });
    await expect(replInput).toBeVisible();

    await replInput.fill("inspect");
    await replInput.press("Enter");
    await expect(page.locator("main section")).toContainText("pET28a-eGFP");
    await expect(page.locator("main section")).toContainText("6,052 bp");

    await replInput.fill("digest EcoRI HindIII");
    await replInput.press("Enter");
    await expect(page.locator("main section")).toContainText(/EcoRI|HindIII|fragment/i);
    await waitForCanvasReady(page);

    // Close REPL before opening notes & modals
    await page.getByRole("button", { name: "Close Bio Console" }).click();

    // 5c. Mini-ELN Lab Notes: click [[@pUC19]] plasmid pill!
    const leftAside = page.locator("aside[aria-label='Workspace sidebar']");
    await leftAside.getByRole("tab", { name: /Notes/ }).click();
    await expect(leftAside.getByText(/eGFP Expression & Y66H/)).toBeVisible();

    // Click the [[@pUC19]] plasmid pill rendered in the lab note preview
    const puc19Pill = leftAside.locator('button[title^="Open pUC19"]').first();
    await expect(puc19Pill).toBeVisible();
    await puc19Pill.click();
    await expect(page.getByRole("tab", { name: /pUC19/ })).toHaveAttribute(
      "aria-selected",
      "true",
    );

    // Switch back to pET28a-eGFP
    await page.getByRole("tab", { name: /pET28a-eGFP/ }).click();

    // 5d. Settings / Agent MCP Setup Modal (including offline Typography switcher + ChatGPT Work HTTP MCP card)
    await page.getByRole("button", { name: "Settings and AI Agent Setup" }).click();
    await expect(page.getByText("Workbench Settings & Agent Setup")).toBeVisible();
    await expect(page.getByRole("radiogroup", { name: "Typography font preset" })).toBeVisible();
    await expect(page.locator("html")).toHaveAttribute("data-font-preset", "native");
    await page.getByRole("radio", { name: /IBM Plex/ }).click();
    await expect(page.locator("html")).toHaveAttribute("data-font-preset", "plex");
    await page.getByRole("radio", { name: /Native Pro/ }).click();
    await expect(page.locator("html")).toHaveAttribute("data-font-preset", "native");
    await page.getByRole("tab", { name: /CLI & AI Agents/ }).click();
    await expect(page.getByRole("button", { name: "Claude Code" })).toBeVisible();
    await expect(page.getByText("claude mcp add pstash")).toBeVisible();
    await expect(page.getByText("ChatGPT Work / Web").first()).toBeVisible();

    // Open 3-Step Migration Wizard directly from Settings
    await page.getByRole("button", { name: /Migrate Library/ }).click();
    await waitForCanvasReady(page);

    // 5e. Verify 3-Step Migration Wizard (SnapGene/Benchling/ApE/Geneious)
    await expect(page.getByText("SnapGene", { exact: true })).toBeVisible();
    await expect(page.getByText("Benchling", { exact: true })).toBeVisible();
    await expect(page.getByText("ApE", { exact: true })).toBeVisible();
    await expect(page.getByText("Geneious Prime", { exact: true })).toBeVisible();

    // Click SnapGene card to show OS paths and capture Screenshot 5: migration-repl.png
    await page.getByText("SnapGene", { exact: true }).click();
    await waitForCanvasReady(page);
    await saveScreenshot(page, "migration-repl.png");

    // Close Migration Wizard
    await page.keyboard.press("Escape");
  });

  test("6. Scientist Workflows: Freezer Primers, Double-Digest, Inline Edit Frameshift, Origin/Flip, Search, Publication SVG & Gel", async ({
    page,
  }) => {
    await dismissQuickStartIfOpen(page);

    const inspectorTabs = page.getByRole("tablist", { name: "Inspector panels" });
    const rightAside = page.locator("aside").last();

    // 6a. Check My Freezer (PrimersPanel) -> scans workspace oligos & predicts eGFP_Fwd + eGFP_Rev amplicon
    await inspectorTabs.getByRole("tab", { name: /Prim/ }).click();
    await expect(rightAside.getByText("Check My Freezer")).toBeVisible();
    await expect(rightAside.getByText(/Predicted PCR Products/)).toBeVisible();
    await expect(rightAside.getByText(/eGFP_Fwd \+ eGFP_Rev/)).toBeVisible();

    // 6b. Double-Digest Buffer & Temp Compatibility (EnzymesPanel)
    await inspectorTabs.getByRole("tab", { name: /Enz/ }).click();
    await expect(rightAside).toContainText(/rCutSmart|Compatible|Sequential Digest Needed/);

    // 6c. Inline Base Edit + Live CDS Frameshift Alert (SelectionHud)
    await inspectorTabs.getByRole("tab", { name: /Feat/ }).click();
    await rightAside.getByText("eGFP", { exact: true }).first().click();
    await waitForCanvasReady(page);
    await page.locator("main footer").getByRole("button", { name: /^Edit$/ }).click();
    const editTextarea = page.locator("main footer form textarea");
    await expect(editTextarea).toBeVisible();
    await editTextarea.fill(">test\nA");
    await expect(page.locator("main footer form")).toContainText("FRAMESHIFT");
    await expect(page.locator("main footer form")).toContainText("FASTA header stripped");
    await page.locator("main footer form").getByRole("button", { name: "Cancel" }).click();

    // 6d. 1-Click Set Origin & Bio REPL flip
    await page.locator("main footer").getByRole("button", { name: "Set Origin" }).click();
    await waitForCanvasReady(page);
    await page.getByRole("button", { name: "Toggle Bio Console & Shell" }).click();
    const replInput = page.getByRole("textbox", { name: "Bio REPL command input" });
    await replInput.fill("flip");
    await replInput.press("Enter");
    await expect(page.locator("main section")).toContainText(/Flipped|reverse-complement/i);
    await page.getByRole("button", { name: "Close Bio Console" }).click();

    // 6e. Workspace-Wide Search across Vault constructs (Cmd+K)
    await page.keyboard.press("ControlOrMeta+k");
    const paletteInput = page.getByRole("combobox", {
      name: /Search commands, constructs, features, DNA motifs/,
    });
    await expect(paletteInput).toBeVisible();
    await paletteInput.fill("SpCas9");
    await expect(page.getByText(/pX330-Cas9/).first()).toBeVisible();
    await page.keyboard.press("Escape");

    // 6f. 1-Click Publication Mode toggle + Export SVG button
    const pubBtn = page.getByTitle(/Toggle Clean Publication Mode/);
    await pubBtn.click();
    await expect(page.getByTitle("Export Publication SVG")).toBeVisible();
    await waitForCanvasReady(page);
    await pubBtn.click(); // restore

    // 6g. Agarose Gel "Run Gel" electrophoretic migration animation
    await inspectorTabs.getByRole("tab", { name: /Gel/ }).click();
    const runGelBtn = rightAside.getByRole("button", { name: /Run Gel/ });
    await expect(runGelBtn).toBeVisible();
    await runGelBtn.click();
    await waitForCanvasReady(page);
  });

  test("7. Cmd+F Find-in-Construct Bar (DNA GAATTC, Match Cycling & Feature eGFP)", async ({
    page,
  }) => {
    await dismissQuickStartIfOpen(page);

    // Open Cmd+F Find bar
    await page.keyboard.press("ControlOrMeta+f");
    const findBar = page.getByRole("search", { name: "Find in active construct" });
    await expect(findBar).toBeVisible();

    const findInput = findBar.getByLabel("Search sequence, peptide, feature, or enzyme");
    await expect(findInput).toBeFocused();

    // Search EcoRI motif GAATTC
    await findInput.fill("GAATTC");
    await waitForCanvasReady(page);
    await expect(findBar).toContainText(/1\/\d+/);
    await expect(page.locator("main footer")).toContainText("6 bp");

    // Search multi-hit DNA motif ATG and cycle matches forward & backward
    await findInput.fill("ATG");
    await waitForCanvasReady(page);
    const countText = await findBar.locator("span.font-mono").first().textContent();
    expect(countText).toMatch(/^1\/\d+$/);
    const totalMatches = Number(countText?.split("/")[1] ?? "0");
    expect(totalMatches).toBeGreaterThan(2);

    await findBar.getByRole("button", { name: "Next match" }).click();
    await expect(findBar).toContainText(`2/${totalMatches}`);
    await findBar.getByRole("button", { name: "Previous match" }).click();
    await expect(findBar).toContainText(`1/${totalMatches}`);

    // Switch to Feat / Enz mode and search eGFP
    await findBar.getByRole("button", { name: "Feat / Enz" }).click();
    await findInput.fill("eGFP");
    await waitForCanvasReady(page);
    await expect(findBar).toContainText(/1\/\d+/);
    await expect(page.locator("main footer")).toContainText(/\d+ bp/);
    await expect(page.locator("main footer")).toContainText(/aa \(Frame \+1\)/);

    // Close find bar with Escape
    await page.keyboard.press("Escape");
    await expect(findBar).toBeHidden();
  });

  test("8. New Construct Modal (Paste FASTA DNA -> Auto-Extract Name -> Create & Open)", async ({
    page,
  }) => {
    await dismissQuickStartIfOpen(page);

    await page.getByRole("button", { name: "New Construct" }).click();
    const modal = page.getByRole("dialog", { name: "New DNA Construct" });
    await expect(modal).toBeVisible();

    const fasta =
      ">TestInsert\nATGGTGAGCAAGGGCGAGGAGCTGTTCACCGGGGTGGTGCCCATCCTGGTCGAGCTGGAC";
    await modal.locator("textarea").fill(fasta);

    // FASTA header should auto-fill the construct name and show 60 bp
    await expect(modal.getByLabel("Construct Name")).toHaveValue("TestInsert");
    await expect(modal).toContainText("60 bp");

    await modal.getByRole("button", { name: "Create Construct" }).click();
    await expect(modal).toBeHidden();
    await waitForCanvasReady(page);

    // Verify TestInsert tab is created, selected, and rendered in the workbench
    await expect(page.getByRole("tab", { name: /TestInsert/ })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    await expect(page.locator("main footer")).toContainText("TestInsert");
    await expect(page.locator("main footer")).toContainText("60 bp");
  });

  test("9. MacBook Air 1280×800 Responsive Viewport (Non-Clipped SelectionHud & More Menu)", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await dismissQuickStartIfOpen(page);
    await waitForCanvasReady(page);

    // Select eGFP so SelectionHud is active with full action strip + More menu
    await page.locator("aside").last().getByText("eGFP", { exact: true }).first().click();
    await waitForCanvasReady(page);

    const footer = page.locator("main footer");
    await expect(footer).toBeVisible();
    const footerBox = await footer.boundingBox();
    expect(footerBox).not.toBeNull();
    expect(footerBox!.x).toBeGreaterThanOrEqual(0);
    expect(footerBox!.x + footerBox!.width).toBeLessThanOrEqual(1280 + 1);
    expect(footerBox!.y + footerBox!.height).toBeLessThanOrEqual(800 + 1);

    const moreBtn = footer.getByRole("button", { name: "More selection actions" });
    await expect(moreBtn).toBeVisible();
    const moreBtnBox = await moreBtn.boundingBox();
    expect(moreBtnBox).not.toBeNull();
    expect(moreBtnBox!.x + moreBtnBox!.width).toBeLessThanOrEqual(1280 + 1);

    // Open More overflow menu and verify items are visible and inside the viewport
    await moreBtn.click();
    const moreMenu = footer.getByRole("menu", { name: "Additional selection actions" });
    await expect(moreMenu).toBeVisible();
    await expect(moreMenu.getByRole("menuitem", { name: /Copy Translation/ })).toBeVisible();
    await expect(moreMenu.getByRole("menuitem", { name: /Design Primers/ })).toBeVisible();
    await expect(moreMenu.getByRole("menuitem", { name: /Design CRISPR gRNA/ })).toBeVisible();
    const menuBox = await moreMenu.boundingBox();
    expect(menuBox).not.toBeNull();
    expect(menuBox!.x).toBeGreaterThanOrEqual(0);
    expect(menuBox!.y).toBeGreaterThanOrEqual(0);
    expect(menuBox!.x + menuBox!.width).toBeLessThanOrEqual(1280 + 1);
    expect(menuBox!.y + menuBox!.height).toBeLessThanOrEqual(800 + 1);
  });

  test("10. Quick-Start Onboarding Tour & '?' Keyboard Shortcuts Modal", async ({ page }) => {
    // Fresh load should display Quick-Start Tour automatically
    const tourDialog = page.getByRole("dialog", {
      name: "Welcome to pStash — Quick-Start Tour",
    });
    await expect(tourDialog).toBeVisible();
    await expect(tourDialog).toContainText("Step 1 of 4");

    // Step forward and dismiss
    await tourDialog.getByRole("button", { name: "Go to step 2" }).click();
    await expect(tourDialog).toContainText("Step 2 of 4");
    await tourDialog.getByRole("button", { name: "Dismiss Quick-Start Tour" }).click();
    await expect(tourDialog).toBeHidden();

    // Press '?' to open Keyboard Shortcuts modal
    await page.keyboard.press("?");
    const shortcutsDialog = page.getByRole("dialog", {
      name: "Keyboard Shortcuts & Canvas Gestures",
    });
    await expect(shortcutsDialog).toBeVisible();
    await expect(shortcutsDialog).toContainText("Navigation & Search");
    await expect(shortcutsDialog).toContainText("Canvas Gestures & ELN");

    // Close shortcuts modal with Escape
    await page.keyboard.press("Escape");
    await expect(shortcutsDialog).toBeHidden();

    // Re-open Quick-Start Tour from Help (?) menu in Title Bar
    await page
      .getByRole("button", { name: "Help, Quick-Start Tour & Keyboard Shortcuts" })
      .click();
    await page.getByRole("menuitem", { name: /Quick-Start Tour/ }).click();
    await expect(tourDialog).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(tourDialog).toBeHidden();
  });

  test("11. Sanger .ab1 Contig Assembly (Make Contig -> Demo Circular Contig -> Stacked Chromatograms -> Open Construct)", async ({
    page,
  }) => {
    await dismissQuickStartIfOpen(page);

    const inspectorTabs = page.getByRole("tablist", { name: "Inspector panels" });
    const rightAside = page.locator("aside").last();

    await inspectorTabs.getByRole("tab", { name: /Verify/ }).click();
    const makeContigTab = rightAside.getByRole("tab", { name: "Make Contig" });
    await expect(makeContigTab).toBeVisible();
    await makeContigTab.click();
    await waitForCanvasReady(page);

    const demoBtn = rightAside.getByRole("button", { name: /Demo Circular Contig/ });
    await expect(demoBtn).toBeVisible();
    await demoBtn.click();
    await waitForCanvasReady(page);

    // Circular head-to-tail closure + 4/4 placed traces + reference comparison + stacked chromatograms
    await expect(rightAside.getByText(/Circular · Closed/)).toBeVisible();
    await expect(rightAside.getByText("4/4 placed")).toBeVisible();
    await expect(rightAside.getByText("Conflicts & Reference Variants")).toBeVisible();
    await expect(rightAside.getByText("Fwd (+1)").first()).toBeVisible();
    await expect(rightAside.getByText("Rev (−1 auto-flipped)").first()).toBeVisible();
    const stackedCount = await rightAside.locator("canvas").count();
    expect(stackedCount).toBeGreaterThanOrEqual(2);

    // Clicking first conflict syncs the Consensus Summary window
    await rightAside.getByRole("button", { name: /CONFLICT/ }).first().click();
    await expect(rightAside.getByText(/Consensus Summary @ bp/)).toBeVisible();

    // Open Contig as Construct creates & selects a new workbench tab
    const openTabsLocator = page
      .getByRole("tablist", { name: "Open constructs" })
      .getByRole("tab");
    const tabsBefore = await openTabsLocator.count();
    await rightAside.getByRole("button", { name: /Open Contig as Construct/ }).click();
    await waitForCanvasReady(page);
    await expect(openTabsLocator).toHaveCount(tabsBefore + 1);
    await expect(openTabsLocator.last()).toHaveAttribute("aria-selected", "true");
  });

  test("12. Circular Origin-Wrapping Selection Edit & Live FASTQ Guard Regression", async ({
    page,
  }) => {
    await dismissQuickStartIfOpen(page);

    // Switch to circular pUC19 (2,686 bp)
    const leftAside = page.locator("aside[aria-label='Workspace sidebar']");
    await leftAside.getByText("pUC19", { exact: true }).first().click();
    await waitForCanvasReady(page);

    // Select an origin-wrapping range 2680..10 (17 bp across bp 1) via Cmd+F
    await page.keyboard.press("ControlOrMeta+f");
    const findBar = page.getByRole("search", { name: "Find in active construct" });
    const findInput = findBar.getByLabel("Search sequence, peptide, feature, or enzyme");
    await findInput.fill("2680..10");
    await waitForCanvasReady(page);
    await page.keyboard.press("Escape");

    const footer = page.locator("main footer");
    await expect(footer).toContainText("17 bp");
    await footer.getByRole("button", { name: /^Edit$/ }).click();
    const editForm = footer.locator("form");
    await expect(editForm).toBeVisible();
    await editForm.getByRole("button", { name: "Delete", exact: true }).click();
    await editForm.getByRole("button", { name: /Delete 17 bp/ }).click();
    await waitForCanvasReady(page);

    // Construct updates to 2,669 bp cleanly without crashing or dropping wrapped range
    await expect(footer).toContainText("2,669 bp");

    // Undo restores 2,686 bp cleanly
    await page.locator("header button[aria-label^='Undo']").click();
    await waitForCanvasReady(page);
    await expect(footer).toContainText("2,686 bp");
  });
});
