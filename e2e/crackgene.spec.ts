import fs from "node:fs";
import path from "node:path";
import { expect, test, type Page } from "@playwright/test";

const DOCS_SCREENSHOT_DIR = path.resolve(process.cwd(), "docs/screenshots");
const ARTIFACT_SCREENSHOT_DIR =
  process.env.CRACKGENE_ARTIFACT_DIR ||
  "/Users/hyojaelee/.t3/userdata/providers/antigravity/ac0a3dfd6dddb20962cecff6ee5fe65e19d3923be20e52c5ab52ff877f7e4c32/antigravity-acp/brain/4e368100-a605-4d2d-a27a-d47fada0b84e";

function ensureDir(dir: string) {
  fs.mkdirSync(dir, { recursive: true });
}

async function saveScreenshot(page: Page, filename: string) {
  ensureDir(DOCS_SCREENSHOT_DIR);
  const docsPath = path.join(DOCS_SCREENSHOT_DIR, filename);
  await page.screenshot({ path: docsPath, fullPage: false });

  if (ARTIFACT_SCREENSHOT_DIR && fs.existsSync(path.dirname(ARTIFACT_SCREENSHOT_DIR))) {
    ensureDir(ARTIFACT_SCREENSHOT_DIR);
    fs.copyFileSync(docsPath, path.join(ARTIFACT_SCREENSHOT_DIR, filename));
  }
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

test.describe("CrackGene Workbench E2E & Visual Verification", () => {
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
      window.localStorage.removeItem("crackgene.workbench.v1");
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
    // Verify Dark Mode startup showing pET28a-eGFP in synchronized Split View
    await expect(page.getByText("CrackGene", { exact: true }).first()).toBeVisible();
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
    await page.getByTitle("Switch to Light Mode").click();
    await waitForCanvasReady(page);
    const lightBg = await page
      .locator("#root > div")
      .first()
      .evaluate((el) => getComputedStyle(el).backgroundColor);
    expect(lightBg).toBe("rgb(255, 255, 255)");
    await saveScreenshot(page, "workbench-light.png");

    // Toggle back to Dark Mode
    await page.getByTitle("Switch to Dark Mode").click();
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
    await page.getByTitle("Map View").click();
    await waitForCanvasReady(page);
    await expect(page.locator("main canvas")).toHaveCount(1);

    await page.getByTitle("Linear Map").click();
    await waitForCanvasReady(page);
    await expect(page.locator("main canvas")).toHaveCount(1);

    await page.getByTitle("Circular Map").click();
    await waitForCanvasReady(page);

    await page.getByTitle("Sequence View").click();
    await waitForCanvasReady(page);
    await expect(page.locator("main canvas")).toHaveCount(1);

    await page.getByTitle("Split View").click();
    await waitForCanvasReady(page);
    await expect(page.locator("main canvas")).toHaveCount(2);
  });

  test("2. Selection & Live Selection HUD (bp range, GC%, Q5 Tm, AA readout)", async ({
    page,
  }) => {
    // Open Bio REPL briefly to select an exact 24 bp primer-sized coding region for Q5 Tm + AA readout
    await page.getByTitle("Bio Console & Shell (Ctrl+`)").click();
    const replInput = page.getByPlaceholder(
      "Type command (Tab autocompletes enzymes & features)…",
    );
    await expect(replInput).toBeVisible();
    await replInput.fill("select 5131..5154");
    await replInput.press("Enter");
    await waitForCanvasReady(page);

    // Close REPL so HUD is clearly checked
    await page.getByTitle("Close Console (Ctrl+`)").click();

    const hud = page.locator("main footer");
    await expect(hud).toContainText("24 bp");
    await expect(hud).toContainText("(5,131..5,154)");
    await expect(hud).toContainText("GC");
    await expect(hud).toContainText("Q5 Tm");
    await expect(hud).toContainText("°C");
    await expect(hud).toContainText("8 aa");
    await expect(hud).toContainText("(Frame +1)");

    // Clear selection via X button and verify idle status bar returns
    await page.getByTitle("Clear Selection (Esc)").click();
    await expect(hud).toContainText("pET28a-eGFP");
    await expect(hud).toContainText("6,052 bp");
  });

  test("3. Cloning Wizards: Golden Gate (Potapov Heatmap + Domestication + CLI), PCR/SDM (Y66H), Batch Combinatorial", async ({
    page,
  }) => {
    // Open Cloning Studio (defaults to Golden Gate)
    await page.getByRole("button", { name: "Clone", exact: true }).click();
    const dialog = page.getByRole("dialog", { name: "CrackGene Cloning Studio" });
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

    // Click Optimize Overhangs button to verify interactive Potapov solver
    await dialog.getByRole("button", { name: /Optimize Overhangs/ }).click();
    await waitForCanvasReady(page);

    // Switch to PCR & SDM Wizard and test Y66H on eGFP
    await dialog.getByRole("tab", { name: /PCR & SDM/ }).click();
    await dialog.getByRole("button", { name: /Site-Directed Mutagenesis/ }).click();
    await waitForCanvasReady(page);

    // Verify Y66H is pre-populated or enter Y66H on eGFP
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

    // Close modal
    await dialog.getByRole("button", { name: "Close cloning wizard" }).click();
    await expect(dialog).toBeHidden();
  });

  test("4. Right Inspector Panels: Features, Enzymes, Verification (Y66H Sanger), CRISPR, Codon Opt, Agarose Gel, History DAG", async ({
    page,
  }) => {
    const inspectorTabs = page.getByRole("tablist", { name: "Inspector panels" });
    const rightAside = page.locator("aside").last();

    // 4a. Features Auto-Annotate
    await inspectorTabs.getByRole("tab", { name: /Feat/ }).click();
    await rightAside.getByRole("button", { name: /Auto-Annotate/ }).click();
    await expect(rightAside).toContainText(/Added|already annotated/i);

    // 4b. Enzymes methylation toggles (Dam / Dcm / CpG)
    await inspectorTabs.getByRole("tab", { name: /Enz/ }).click();
    await expect(rightAside.getByText("Restriction Enzymes")).toBeVisible();
    const damCheckbox = rightAside.getByLabel("Dam");
    const cpgCheckbox = rightAside.getByLabel("CpG");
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
    await rightAside.getByRole("button", { name: /Attach Verification to Construct/ }).click();
    await chromophoreRow.click();
    await waitForCanvasReady(page);

    // Capture Screenshot 4: verification-gel.png (shows Sanger Y66H/Y67H MISMATCHES + ChromatogramCanvas + Map Verification Ring)
    await saveScreenshot(page, "verification-gel.png");

    // 4d. CRISPR Panel: verify ranked SpCas9 guides w/ Doench score
    await inspectorTabs.getByRole("tab", { name: /CRISPR/ }).click();
    await expect(rightAside.getByText("CRISPR gRNA Designer")).toBeVisible();
    await expect(rightAside.getByText("Doench RS2 On-Target").first()).toBeVisible();
    await expect(rightAside.getByText("#1", { exact: true }).first()).toBeVisible();

    // 4e. Codon Optimizer
    await inspectorTabs.getByRole("tab", { name: /Codon/ }).click();
    await expect(rightAside.getByText("Codon Optimization", { exact: true })).toBeVisible();
    await rightAside.getByRole("button", { name: /Optimize Codons/ }).click();
    await expect(rightAside.getByText("100% Protein Identity Verified")).toBeVisible();

    // 4f. Agarose Gel (AgaroseGelCanvas)
    await inspectorTabs.getByRole("tab", { name: /Gel/ }).click();
    await expect(rightAside.getByText("Agarose Gel Simulator")).toBeVisible();
    await expect(rightAside.locator("canvas")).toHaveCount(1);
    await waitForCanvasReady(page);

    // 4g. History DAG
    await inspectorTabs.getByRole("tab", { name: /DAG/ }).click();
    await expect(rightAside.getByText("Cloning History & Provenance")).toBeVisible();
    await expect(rightAside.locator("svg").first()).toBeVisible();
  });

  test("5. Cmd+K Palette, PyMOL Bio REPL, Mini-ELN Lab Notes Pill, Settings MCP Modal & 3-Step Migration Wizard", async ({
    page,
  }) => {
    // 5a. Cmd+K Command Palette
    await page.keyboard.press("ControlOrMeta+k");
    const paletteInput = page.getByPlaceholder(
      /Jump to construct, feature, enzyme/,
    );
    await expect(paletteInput).toBeVisible();
    await paletteInput.fill("goto 1420");
    await expect(page.getByText(/1,420/)).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(paletteInput).toBeHidden();

    // 5b. PyMOL Bio REPL Drawer: run `inspect` and `digest EcoRI HindIII`
    await page.getByTitle("Bio Console & Shell (Ctrl+`)").click();
    const replInput = page.getByPlaceholder(
      "Type command (Tab autocompletes enzymes & features)…",
    );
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
    await page.getByTitle("Close Console (Ctrl+`)").click();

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

    // 5d. Settings / Agent MCP Setup Modal
    await page.getByTitle("Settings & AI Agent Setup").click();
    await expect(page.getByText("Workbench Settings & Agent Setup")).toBeVisible();
    await page.getByRole("button", { name: /CLI & AI Agents/ }).click();
    await expect(page.getByRole("button", { name: "Claude Code" })).toBeVisible();
    await expect(page.getByText("claude mcp add crackgene")).toBeVisible();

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

  test("6. Wave 6 Scientist Pain Points & 120fps Motion Upgrades", async ({ page }) => {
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
    await page.locator("main footer").getByRole("button", { name: /Set Origin/ }).click();
    await waitForCanvasReady(page);
    await page.getByTitle("Bio Console & Shell (Ctrl+`)").click();
    const replInput = page.getByPlaceholder(
      "Type command (Tab autocompletes enzymes & features)…",
    );
    await replInput.fill("flip");
    await replInput.press("Enter");
    await expect(page.locator("main section")).toContainText(/Flipped|reverse-complement/i);
    await page.getByTitle("Close Console (Ctrl+`)").click();

    // 6e. Workspace-Wide Search across Vault constructs (Cmd+K)
    await page.keyboard.press("ControlOrMeta+k");
    const paletteInput = page.getByPlaceholder(/Jump to construct, feature, enzyme/);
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
});
