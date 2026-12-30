import { test } from '@playwright/test';
import rawConfig from '../../workload-metadata/CCASInQueueReproSdb706.json' with { type: 'json' };
import { resolve } from 'path';
import { fileURLToPath } from 'url';
import { dirname } from 'path';
import { existsSync, mkdirSync } from 'fs';
import { pid } from 'process';

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);

// Extract config from workload metadata structure
// Access arguments from: tasks[0].scripts[0].arguments
const config = rawConfig.tasks?.[0]?.scripts?.[0]?.arguments || {};

// Duration (minutes) to keep agent online - from task level or arguments
const getMaxDurationMins = () => {
  const fromEnv = process.env.max_duration_in_mins != null && process.env.max_duration_in_mins !== ''
    ? Number(process.env.max_duration_in_mins) : NaN;
  if (!isNaN(fromEnv)) return fromEnv;
  const fromTask = rawConfig.tasks?.[0]?.max_duration_in_mins;
  if (fromTask != null && fromTask !== '') return Number(fromTask) || 35;
  const fromArgs = config.max_duration_in_mins;
  if (fromArgs != null && fromArgs !== '') return Number(fromArgs) || 35;
  return 35;
};

// [NOT-ACCEPT] CCAS-Voice-Inqueue-CallNotAccept: same flow as the repro spec below, but the agent takes
// NO ACTION on an offered call: it neither accepts nor declines. Only this spec differs.
// (Function acceptIncomingCallAndWaitForEnd keeps its name but now only observes.)
// [INQ-REPRO] In-Queue "prompt not stopped after agent accept" reproduction.
// The ONLY behavioural change vs the reference spec (6kCCASInboundHA_Inb_split_1_Modified_5Min /
// CCASVoiceLongevitySdb706): the reference held each call up to (call_duration_in_mins + 1) min
// so SIPp ended it. Here the agent holds each call for a per-call uniform-random 60–120s,
// anchored on the Accept click, and then ENDS IT FROM THE AGENT SIDE via Close VC / End Call.
// Range is overridable via workload arguments or env `callHoldMinMs` / `callHoldMaxMs`.
// SIPp call length must be LONGER than (queue wait + callHoldMaxMs) so the agent ends the call.
const INQ_TAG = '[INQ-REPRO]';
const randomCallHoldMs = (minMs = 60000, maxMs = 120000) => {
  const lo = Math.min(minMs, maxMs);
  const hi = Math.max(minMs, maxMs);
  return lo + Math.floor(Math.random() * (hi - lo + 1)); // uniform integer ms in [lo, hi]
};

// Helper function to get screenshot path with username and unique identifier
// FPSx pattern: await page.screenshot({ path: '/results/screenshot.png' });
// For parallel runs, we include username and process ID to make paths unique per test instance
let screenshotBaseDir = null; // Cache the base directory per test run

const getScreenshotPath = (filename) => {
  // Get username from process.env or config (available in all functions)
  const username = process.env.username || config.username || 'unknown';
  // Extract username part before @ for cleaner folder names
  const usernamePart = username.split('@')[0];

  // Create unique identifier for parallel runs: username_processID_timestamp
  // This ensures each parallel test instance gets its own folder
  if (!screenshotBaseDir) {
    const timestamp = Date.now();
    const uniqueId = `${usernamePart}_${pid}_${timestamp}`;
    screenshotBaseDir = uniqueId;
  }

  // Use absolute path /results/ for FPSx (as shown in FPSx sample code)
  const fpsxResultsPath = '/results';

  // Create subdirectory with unique identifier: /results/username_pid_timestamp/
  const userScreenshotsDir = `${fpsxResultsPath}/${screenshotBaseDir}`;

  // Try to create directories if they don't exist (for local runs)
  // In FPSx Docker environment, /results/ already exists
  if (!existsSync(fpsxResultsPath)) {
    try {
      mkdirSync(fpsxResultsPath, { recursive: true });
    } catch (error) {
      // If we can't create /results/ (e.g., permission denied on local machine), fallback to local directory
      const localResultsDir = resolve(__dirname, '..', '..', 'results');
      if (!existsSync(localResultsDir)) {
        mkdirSync(localResultsDir, { recursive: true });
      }
      const localUserDir = resolve(localResultsDir, screenshotBaseDir);
      if (!existsSync(localUserDir)) {
        mkdirSync(localUserDir, { recursive: true });
      }
      return resolve(localUserDir, filename);
    }
  }

  // Create user-specific screenshots directory
  if (!existsSync(userScreenshotsDir)) {
    try {
      mkdirSync(userScreenshotsDir, { recursive: true });
    } catch (error) {
      // If can't create user dir, fallback to root results with unique identifier in filename
      return `${fpsxResultsPath}/${screenshotBaseDir}_${filename}`;
    }
  }

  // Return path: /results/username_pid_timestamp/filename.png
  return `${userScreenshotsDir}/${filename}`;
};

// Helper function to get numeric config value (process.env values are strings, need conversion)
const getNumberConfig = (key, defaultValue = 0) => {
  const envValue = process.env[key];
  const configValue = config[key];
  if (envValue !== undefined && envValue !== null && envValue !== '') {
    const num = Number(envValue);
    if (!isNaN(num)) return num;
  }
  if (configValue !== undefined && configValue !== null && configValue !== '') {
    const num = Number(configValue);
    if (!isNaN(num)) return num;
  }
  return defaultValue;
};

const ACCESSORS = {
  // Omni-Channel
  omniChannel: '//div[contains(@class, "oneUtilityBarItem")]/button/span[text()="Omni-Channel"]',
  omniChannelOnline: '//div[contains(@class, "oneUtilityBarItem")]/button/span[text()="Omni-Channel (Online)"]',
  // The Omni status-change button uses .slds-button_icon-bare; the "More Tabs" utility-bar
  // overflow chevron only has .slds-button (no _icon-bare), so this reliably differentiates.
  statusDropDown: '.oneUtilityBarPanel .slds-dropdown-trigger button.slds-button_icon-bare',
  availableForVoice: '//div[contains(@class, "slds-dropdown__item")]//span[text()="Available"]',

  // Incoming Call
  // Some AQM orgs keep the tab label as "Inbox (0)" even when a call rings; the
  // reliable signal is the item-count text ("1/1 items", "2/2 items", ...) in the
  // Omni list header, or the checkmark/Accept button rendered on the item card.
  inbox: '//span[contains(text(), "Inbox (1)")]',
  inboxItemCount: '//*[self::span or self::div or self::p][contains(normalize-space(text()), "/") and contains(normalize-space(text()), "items") and not(starts-with(normalize-space(text()), "0/"))]',
  // Match the PROVEN SDB704 locator: title-only. (The real reason accepts were failing
  // was the Omni-Channel panel not being open — see ensureOmniPanelOpen — but keep this
  // aligned with the working SDB704 spec rather than the broader aria-label variant.)
  acceptIncomingMessage: '//button[contains(@title,\'Accept\')]',
  // [DECLINE] Decline (X) button on the offered work item and optional decline-reason confirm.
  // NOTE: title text is unverified against this org's UI — adjust if the offer card differs.
  declineIncomingMessage: '//button[contains(@title,\'Decline\')]',
  declineConfirmButton: '//button[contains(@class, "slds-button_brand") and (normalize-space(text())="Decline" or normalize-space(text())="Confirm")]',
  connectedIcon: '//div[contains(@class,"slds-col slds-m-vertical_xx-small")]//span[text()="Connected"]',
  muteButton: '//button[contains(@title,\'Mute\')]',

  // Messages
  customerFirstMessage: '//*[contains(@class, "slds-is-relative") and contains(@class, "slds-chat-message__text") and contains(@class, "slds-chat-message__text_inbound")]',
  agentFirstMessage: '//*[contains(@class, "slds-is-relative") and contains(@class, "slds-chat-message__text") and contains(@class, "slds-chat-message__text_outbound")]',

  // Ending Call
  closeVC: '//button[contains(@title,\'Close VC-\')]',
  phoneTab: '//a[contains(@title,\'Phone\')]',
  endCallButton: '//button[contains(@title,\'End\')]',
  endCallConfirmButton: '//button[contains(@class, "slds-button_brand") and contains(@class, "saveBtn") and text()="End Call"]',

  // Voice Session ID
  voiceSessionId: '//div[@data-target-selection-name="sfdc:RecordField.VoiceCall.VendorCallKey"]//span[@class="uiOutputText"]',
};

const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// ============================================================
// LOGIN TO SALESFORCE (Based on CCASLogin.js)
// ============================================================
function constructLoginUrl(server, auraMode) {
  const baseUrl = new URL(server);
  const BASE_LOGIN_PAGE = '/one/one.app';

  let loginPath = BASE_LOGIN_PAGE;
  if (auraMode && auraMode.length) {
    loginPath += `?aura.mode=${auraMode}`;
  }

  // Set startURL as a query parameter
  baseUrl.searchParams.set('startURL', loginPath);
  return baseUrl.toString();
}

async function loginToSalesforce(page) {
  const logger = { info: console.log, warn: console.warn, error: console.error };
  // Following FPSx pattern: use process.env for credentials
  const username = process.env.username || config.username;
  const password = process.env.password || config.password;
  const queueName = process.env.queueName || config.queueName;
  const server = process.env.server || config.server;
  const app = process.env.app || config.app;
  const waitTime = getNumberConfig('loginWaitTimeout', 30000);

  const ACCESSORS = {
    username: '#username',
    password: '#password',
    form: '#login_form',
    formSubmitBtn: '#Login',
    // Target the button unambiguously to avoid strict-mode multi-match when both
    // <one-app-launcher-header> and its inner button are present.
    appLauncher: '.appLauncher button, one-app-launcher-header button, button.slds-icon-waffle_container, button[title="App Launcher"]',
    recordingModal: 'lightning-modal',
    iAgreeButton: 'lightning-button[data-id="agree-button"] button',
  };

  try {
    // Step 1: Navigate to login URL with aura mode
    const loginUrl = constructLoginUrl(server, process.env.auraMode || config.auraMode);
    logger.info(`\n##### [CCAS] Agent ${username} ${queueName} : ************* Navigating to login URL: ${loginUrl} **************\n`);

    // Navigate with error handling - some servers may redirect
    try {
      await page.goto(loginUrl, { waitUntil: 'domcontentloaded', timeout: waitTime });
    } catch (error) {
      // If URL with startURL fails, try base URL and let Salesforce redirect
      if (error.message.includes('ERR_HTTP_RESPONSE_CODE_FAILURE')) {
        logger.info(`\n##### [CCAS] Agent ${username} ${queueName} : ************* URL with startURL failed, trying base URL **************\n`);
          await page.goto(server, { waitUntil: 'domcontentloaded', timeout: waitTime });
      } else {
        throw error;
      }
    }

    // Step 2: Handle login form (two-step: username first, then password)
    console.log('👤 Step 2: Entering credentials');
    await page.locator(ACCESSORS.form).waitFor({ state: 'visible', timeout: waitTime });

    // Step 2a: Enter username and click Log In
    await page.fill(ACCESSORS.username, username);
    await page.click(ACCESSORS.formSubmitBtn);
    logger.info(`\n##### [CCAS] Agent ${username} ${queueName} : ************* Entered username, clicked Log In **************\n`);

    // Step 2b: Wait for password field and enter password
    await page.locator(ACCESSORS.password).waitFor({ state: 'visible', timeout: waitTime });
    await page.fill(ACCESSORS.password, password);
    await page.click(ACCESSORS.formSubmitBtn);
    logger.info(`\n##### [CCAS] Agent ${username} ${queueName} : ************* Entered password, clicked Log In **************\n`);

    // Step 3: Wait for page to load. Different Lightning orgs render either the
    // <one-app-launcher-header> custom element or a plain .appLauncher button, and some
    // orgs skip both and land straight in an app (App Launcher button in the global nav).
    console.log('⏳ Step 3: Waiting for page to load');
    await page.waitForFunction(
      () => {
        if (document.readyState !== 'complete') return false;
        return (
          document.querySelector('one-app-launcher-header') !== null ||
          document.querySelector('.appLauncher') !== null ||
          document.querySelector('one-appnav') !== null ||
          document.querySelector('button.slds-icon-waffle_container') !== null ||
          document.querySelector('[data-aura-class="oneAppNavContainer"]') !== null
        );
      },
      { timeout: waitTime }
    );

    // Step 4: Check for recording modal popup (new orgs)
    logger.info(`\n##### [CCAS] Agent ${username} ${queueName} : ************* Checking for recording modal popup... **************\n`);

    try {
      const modalExists = await page.locator(ACCESSORS.recordingModal).count() > 0;
      if (modalExists) {
        logger.info(`\n##### [CCAS] Agent ${username} ${queueName} : ************* Recording modal detected, handling... **************\n`);

        // Wait for modal to be fully loaded
        await page.locator(ACCESSORS.recordingModal).waitFor({ state: 'visible', timeout: 5000 });

        // Click I Agree button
        await page.locator(ACCESSORS.iAgreeButton).waitFor({ state: 'visible', timeout: 3000 });
        await page.locator(ACCESSORS.iAgreeButton).click();
        logger.info(`\n##### [CCAS] Agent ${username} ${queueName} : ************* Clicked I Agree button ************** ${new Date().toISOString()} \n`);

        // Wait for modal to disappear
        await page.waitForFunction(
          () => {
            return document.querySelector('lightning-modal') === null;
          },
          { timeout: 10000 }
        );

        logger.info(`\n##### [CCAS] Agent ${username} ${queueName} : ************* Recording modal dismissed ************** ${new Date().toISOString()} \n`);
      } else {
        logger.info(`\n##### [CCAS] Agent ${username} ${queueName} : ************* No recording modal detected ************** ${new Date().toISOString()} \n`);
      }
    } catch (popupError) {
      logger.info(`\n##### [CCAS] Agent ${username} ${queueName} : ************* Error checking for popup: ${popupError.message} ************** ${new Date().toISOString()} \n`);
    }

    // Wait a bit more to ensure any popup is fully dismissed
    await delay(2000);

    // Step 5: Handle app selection (Service Console)
    console.log('📱 Step 4: Selecting Service Console app');
    const appSelector = `.appName [title='${app}']`;
    const appExists = await page.locator(appSelector).count() > 0;

    if (!appExists) {
      logger.info(`\n##### [CCAS] Agent ${username} ${queueName} : ************* App not found, opening app launcher ************** ${new Date().toISOString()} \n`);

      // Strict-mode-safe: appLauncher selector may match both <one-app-launcher-header>
      // and the "App Launcher" button inside it on some orgs. First match is the button.
      await page.locator(ACCESSORS.appLauncher).first().click();
      await delay(2000);

      // Search for the app
      const searchInput = page.locator('input[placeholder="Search apps and items..."], input[placeholder="Search apps or items..."], input[placeholder="Search apps..."]').first();
      await searchInput.fill(app);
      await delay(2000);

      // Click on the app tile
      await page.locator('a[class="appTileTitle"] mark, [class="appTileTitleNoDesc"] mark, one-app-launcher-menu-item lightning-formatted-rich-text span p').first().click();

      // Wait for app to load
      await page.waitForFunction(
        () => {
          if (document.readyState !== 'complete') return false;
          return (
            document.querySelector('one-app-launcher-header') !== null ||
            document.querySelector('.appLauncher') !== null ||
            document.querySelector('one-appnav') !== null ||
            document.querySelector('button.slds-icon-waffle_container') !== null ||
            document.querySelector('[data-aura-class="oneAppNavContainer"]') !== null
          );
        },
        { timeout: waitTime }
      );
    } else {
      logger.info(`\n##### [CCAS] Agent ${username} ${queueName} : ************* App already selected ************** ${new Date().toISOString()} \n`);
    }

    logger.info(`\n##### [CCAS] Agent ${username} ${queueName} : ************* Login completed successfully ************** ${new Date().toISOString()} \n`);
    console.log('✅ Login successful');

  } catch (error) {
    logger.error(`\n##### [CCAS] Agent ${username} ${queueName} : ************* Login failed: ${error.message} ************** ${new Date().toISOString()} \n`);
    throw error;
  }
}

// ============================================================
// OPEN WEBRTC GATEWAY
// ============================================================
async function openWebRTCGateway(page) {
  const logger = { info: console.log, warn: console.warn };
  const url = process.env.webrtcGatewayUrl || config.webrtcGatewayUrl;
  const timeoutMs = getNumberConfig('webrtcGatewayTimeout', 10000);

  const currentUrl = page.url();
  logger.info(`\n##### [CCAS] Current URL: ${currentUrl} ************** ${new Date().toISOString()}\n`);

  logger.info(`\n##### [CCAS] Navigating to WebRTC Gateway URL: ${url} ************** ${new Date().toISOString()}\n`);

  // Navigate to WebRTC gateway using JavaScript to preserve Chrome flags
  await page.evaluate((gatewayUrl) => {
    window.location.href = gatewayUrl;
  }, url);

  await delay(2000);

  if (process.env.screenshot || config.screenshot) {
    try {
      await page.screenshot({ path: getScreenshotPath('OpenWebRTCGateway_SecurityWarning_Before.png') });
    } catch (screenshotError) {
      logger.warn(`\n##### [CCAS] Screenshot failed: ${screenshotError.message} ************** ${new Date().toISOString()}\n`);
    }
  }

  // Handle security warning page
  try {
    // Check if "Advanced" button exists and click it
    try {
      const advancedButton = page.locator('#details-button');
      if (await advancedButton.count() > 0) {
        await advancedButton.click();
        logger.info(`\n##### [CCAS] Security warning detected, clicked Advanced button ************** ${new Date().toISOString()}\n`);
        await delay(1000);
      }
    } catch (error) {
      logger.info(`\n##### [CCAS] Advanced button not found or already clicked: ${error.message} ************** ${new Date().toISOString()}\n`);
    }

    // Check if "Proceed" link exists and click it
    try {
      const proceedLink = page.locator('#proceed-link');
      if (await proceedLink.count() > 0) {
        await proceedLink.click();
        logger.info(`\n##### [CCAS] Clicked Proceed link to bypass security warning ************** ${new Date().toISOString()}\n`);
        await delay(2000);
      } else {
        // Try alternative: click the link by text content using JavaScript
        const clicked = await page.evaluate(() => {
          const links = Array.from(document.querySelectorAll('a'));
          const proceedLink = links.find(link => link.textContent && link.textContent.includes('Proceed to gateway'));
          if (proceedLink) {
            proceedLink.click();
            return true;
          }
          return false;
        });
        if (clicked) {
          await delay(2000);
          logger.info(`\n##### [CCAS] Clicked Proceed link via JavaScript ************** ${new Date().toISOString()}\n`);
        } else {
          logger.warn(`\n##### [CCAS] Proceed link not found on page ************** ${new Date().toISOString()}\n`);
        }
      }
    } catch (error) {
      logger.warn(`\n##### [CCAS] Could not find or click Proceed link: ${error.message} ************** ${new Date().toISOString()}\n`);
    }
  } catch (error) {
    logger.warn(`\n##### [CCAS] Security warning page not detected or already bypassed: ${error.message} ************** ${new Date().toISOString()}\n`);
  }

  if (process.env.screenshot || config.screenshot) {
    try {
      await page.screenshot({ path: getScreenshotPath('OpenWebRTCGateway_SecurityWarning_After.png') });
    } catch (screenshotError) {
      logger.warn(`\n##### [CCAS] Screenshot failed: ${screenshotError.message} ************** ${new Date().toISOString()}\n`);
    }
  }

  logger.info(`\n##### [CCAS] WebRTC Gateway URL opened and security warning handled successfully ************** ${new Date().toISOString()}\n`);

  // Open second WebRTC gateway (webrtcGatewayUrl2) if configured, before going back to original URL
  const url2 = process.env.webrtcGatewayUrl2 || config.webrtcGatewayUrl2;
  if (url2) {
    logger.info(`\n##### [CCAS] Navigating to WebRTC Gateway URL 2: ${url2} ************** ${new Date().toISOString()}\n`);
    await page.evaluate((gatewayUrl) => {
      window.location.href = gatewayUrl;
    }, url2);
    await delay(2000);

    if (process.env.screenshot || config.screenshot) {
      try {
        await page.screenshot({ path: getScreenshotPath('OpenWebRTCGateway2_SecurityWarning_Before.png') });
      } catch (e) { logger.warn(`Screenshot failed: ${e.message}`); }
    }

    try {
      const advancedButton2 = page.locator('#details-button');
      if (await advancedButton2.count() > 0) {
        await advancedButton2.click();
        logger.info(`\n##### [CCAS] Gateway 2: clicked Advanced button ************** ${new Date().toISOString()}\n`);
        await delay(1000);
      }
    } catch (e) { logger.warn(`\n##### [CCAS] Gateway 2: Advanced button: ${e.message} **************\n`); }

    try {
      const proceedLink2 = page.locator('#proceed-link');
      if (await proceedLink2.count() > 0) {
        await proceedLink2.click();
        logger.info(`\n##### [CCAS] Gateway 2: clicked Proceed link ************** ${new Date().toISOString()}\n`);
        await delay(2000);
      } else {
        const clicked2 = await page.evaluate(() => {
          const links = Array.from(document.querySelectorAll('a'));
          const link = links.find(l => l.textContent && l.textContent.includes('Proceed to gateway'));
          if (link) { link.click(); return true; }
          return false;
        });
        if (clicked2) await delay(2000);
      }
    } catch (e) { logger.warn(`\n##### [CCAS] Gateway 2: Proceed link: ${e.message} **************\n`); }

    logger.info(`\n##### [CCAS] WebRTC Gateway URL 2 opened and security handled ************** ${new Date().toISOString()}\n`);
  }

  // Navigate back to the original URL
  logger.info(`\n##### [CCAS] Navigating back to original URL: ${currentUrl} ************** ${new Date().toISOString()}\n`);
  await page.evaluate((originalUrl) => {
    window.location.href = originalUrl;
  }, currentUrl);
  await delay(1000);

  // Wait for page to load after navigation
  await page.waitForLoadState('domcontentloaded');
  await delay(500);

  logger.info(`\n##### [CCAS] Navigated back to Salesforce login page ************** ${new Date().toISOString()}\n`);
}

// ============================================================
// SET OMNI-CHANNEL ONLINE
// ============================================================
async function setOmniChannelOnline(page) {
  const logger = { info: console.log, error: console.error };
  const username = process.env.username || config.username;
  const queueName = process.env.queueName || config.queueName;
  const timeoutMs = getNumberConfig('ccasTimeout', 50000);
  const startTime = Date.now();

  try {
    console.log('📞 Step: Setting Omni-Channel to Online');

    // Click on Omni-Channel
    await page.locator(`xpath=${ACCESSORS.omniChannel}`).waitFor({ state: 'visible', timeout: timeoutMs });
    await page.locator(`xpath=${ACCESSORS.omniChannel}`).click();
    logger.info(`\n##### [CCAS] Agent ${username} ${queueName} : ************* Clicked on Omni-Channel **************${new Date().toISOString()}\n`);

    if (process.env.screenshot || config.screenshot) {
      await page.screenshot({ path: getScreenshotPath('OmniChannelSetOnline_clickOmniChannel.png') });
    }

    // Wait for status dropdown
    await page.locator(ACCESSORS.statusDropDown).first().waitFor({ state: 'visible', timeout: timeoutMs });
    logger.info(`\n##### [CCAS] Agent ${username} ${queueName} : ************* Able to enter inside Omni-Channel  **************${new Date().toISOString()}\n`);

    if (process.env.screenshot || config.screenshot) {
      await page.screenshot({ path: getScreenshotPath('OmniChannelSetOnline_viewStatusDropdown.png') });
    }

    // Open the status menu. Only click if collapsed (aria-expanded !== "true"),
    // otherwise the click would toggle an already-open menu closed.
    const dropdownTrigger = page.locator(ACCESSORS.statusDropDown).first();
    const initiallyExpanded = await dropdownTrigger.getAttribute('aria-expanded');
    if (initiallyExpanded !== 'true') {
      await dropdownTrigger.click();
      logger.info(`\n##### [CCAS] Agent ${username} ${queueName} : ************* Clicked on Status DropDown  **************${new Date().toISOString()}\n`);
    } else {
      logger.info(`\n##### [CCAS] Agent ${username} ${queueName} : ************* Status dropdown already open (aria-expanded=true), skipping open click  **************${new Date().toISOString()}\n`);
    }

    if (process.env.screenshot || config.screenshot) {
      await page.screenshot({ path: getScreenshotPath('OmniChannelSetOnline_clickStatusDropDown.png') });
    }

    // Wait for "Available" option to become visible. Salesforce can render the menuitem
    // hidden if the popover is not yet mounted; retry the trigger a couple of times.
    // Selector is broad on purpose: different Lightning versions use <a role="menuitem">
    // vs <lightning-menu-item> vs plain <li>. We also drop the aria-disabled="false"
    // constraint because some orgs omit the attribute entirely for enabled items.
    logger.info(`\n##### [CCAS] Agent ${username} ${queueName} : ************* Waiting for "Available" option to be enabled  **************${new Date().toISOString()}\n`);
    const availableOption = page.locator(
      [
        'a[role="menuitem"]:has-text("Available")',
        '[role="menuitem"]:has-text("Available")',
        'li:has-text("Available")',
      ].join(', ')
    ).filter({ hasNotText: 'Not Available' }).first();
    const OPEN_ATTEMPTS = 4;
    let opened = false;
    for (let attempt = 1; attempt <= OPEN_ATTEMPTS; attempt++) {
      try {
        await availableOption.waitFor({ state: 'visible', timeout: 8000 });
        opened = true;
        break;
      } catch {
        logger.info(`\n##### [CCAS] Agent ${username} ${queueName} : ************* "Available" not visible on attempt ${attempt}/${OPEN_ATTEMPTS}; toggling dropdown  **************${new Date().toISOString()}\n`);
        try {
          const expanded = await dropdownTrigger.getAttribute('aria-expanded');
          if (expanded === 'true') {
            // Menu is open but option is hidden - close then reopen
            await dropdownTrigger.click();
            await delay(500);
          }
          await dropdownTrigger.click();
          await delay(1000);
        } catch (toggleErr) {
          logger.info(`\n##### [CCAS] Agent ${username} ${queueName} : ************* Toggle attempt ${attempt} failed: ${toggleErr.message}  **************\n`);
        }
      }
    }
    if (!opened) {
      // Final long-wait fallback so we still respect the original timeout envelope
      await availableOption.waitFor({ state: 'visible', timeout: timeoutMs });
    }
    await availableOption.click();
    logger.info(`\n##### [CCAS] Agent ${username} ${queueName} : ************* Clicked "Available" — waiting for presence to transition Online  **************${new Date().toISOString()}\n`);

    // Wait until the Presence service actually reports Online. Clicking "Available"
    // fires an async server round-trip; the panel briefly shows "Connecting" while
    // Offline. Success signals we can rely on:
    //   - Utility-bar shows "Omni-Channel (Online)" (bottom bar) OR
    //   - Panel top shows "Available" without a sibling "Connecting" badge
    // We poll for up to ccasTimeout, and re-click "Available" if presence stays
    // Offline for > 8s (some orgs drop the first click when server is warming up).
    const onlineBottomBar = page.locator(`xpath=${ACCESSORS.omniChannelOnline}`).first();
    const presenceReady = async () => {
      if (await onlineBottomBar.count() > 0 && await onlineBottomBar.isVisible().catch(() => false)) return true;
      // Panel-based fallback: <div>Available</div> with NO sibling "Connecting" text.
      const state = await page.evaluate(() => {
        const panel = document.querySelector('.oneUtilityBarPanel');
        if (!panel) return { available: false, connecting: false, offline: false };
        const text = panel.textContent || '';
        return {
          available: /(^|\s)Available(\s|$)/.test(text) && !/Not Available/.test(text),
          connecting: /Connecting/.test(text),
          offline: /(^|\s)Offline(\s|$)/.test(text),
        };
      });
      return state.available && !state.connecting && !state.offline;
    };
    const presenceDeadline = Date.now() + timeoutMs;
    let presenceOk = false;
    let lastReclickAt = Date.now();
    while (Date.now() < presenceDeadline) {
      if (await presenceReady()) { presenceOk = true; break; }
      if (Date.now() - lastReclickAt > 8000) {
        try {
          const stillOpen = page.locator(
            [
              'a[role="menuitem"]:has-text("Available")',
              '[role="menuitem"]:has-text("Available")',
              'li:has-text("Available")',
            ].join(', ')
          ).filter({ hasNotText: 'Not Available' }).first();
          if (await stillOpen.count() > 0 && await stillOpen.isVisible().catch(() => false)) {
            await stillOpen.click().catch(() => {});
            logger.info(`\n##### [CCAS] Agent ${username} ${queueName} : ************* Re-clicked "Available" (presence still transitioning)  **************${new Date().toISOString()}\n`);
          } else {
            const trigger = page.locator(ACCESSORS.statusDropDown).first();
            const isExpanded = await trigger.getAttribute('aria-expanded').catch(() => null);
            if (isExpanded !== 'true') await trigger.click().catch(() => {});
          }
        } catch { /* keep polling */ }
        lastReclickAt = Date.now();
      }
      await delay(500);
    }
    if (!presenceOk) {
      throw new Error(`Presence did not transition to Online within ${timeoutMs}ms after clicking "Available".`);
    }
    logger.info(`\n##### [CCAS] Agent ${username} ${queueName} : ************* Selected Available For Voice — presence Online confirmed  **************${new Date().toISOString()}\n`);

    if (process.env.screenshot || config.screenshot) {
      await page.screenshot({ path: getScreenshotPath('InboxImage_OmniChannelSetOnline.png') });
    }

    const endTime = Date.now();
    await delay(5000); // Wait for 5 seconds to start the SIPP test
    logger.info(`\n##### [CCAS] Agent ${username} ${queueName} : ************* waited for 5000 ms to start the SIPP test **************${new Date().toISOString()}\n`);

    const ept = endTime - startTime;
    logger.info(`\n##### [CCAS] Agent ${username} ${queueName} : ************* EPT for OmniChannelSetOnline (Click to Available): ${ept}ms **************\n`);
    logger.info(`\n##### [CCAS] Agent ${username} ${queueName} : ************* OmniChannelSetOnline (Click to Available) completed at ${new Date().toISOString()} **************\n`);

    if (process.env.screenshot || config.screenshot) {
      await page.screenshot({ path: getScreenshotPath('OmniChannelSetOnline_SelectedAvailableForVoice.png') });
    }

    return ept;
  } catch (error) {
    const endTime = Date.now();
    const ept = endTime - startTime;
    logger.error(`\n##### [CCAS] Agent ${username} ${queueName} : ************* Error in OmniChannelSetOnline after ${ept}ms: ${error.message} **************\n`);
    throw error;
  }
}


// ============================================================
// VERIFY CALL CONNECTED (after call is connected: WebRTC/console, backdrop, connected icon, voice session ID, page URL)
// ============================================================
async function verifyCallConnected(page) {
  const logger = { info: console.log, warn: console.warn, error: console.error };
  const username = process.env.username || config.username;
  const queueName = process.env.queueName || config.queueName;
  const timeoutMs = getNumberConfig('ccasTimeout', 50000);

  await delay(500);

  // WebRTC / console monitoring (same as CCASVoiceCall acceptIncomingCall)
  try {
    await page.evaluate(() => {
      if (window.RTCPeerConnection) {
        const pcPrototype = RTCPeerConnection.prototype;
        const originalCreateOffer = pcPrototype.createOffer;
        let callCount = 0;
        pcPrototype.createOffer = function (...args) {
          callCount++;
          console.log(`[RTCPeerConnection] createOffer called (count: ${callCount})`);
          return originalCreateOffer.apply(this, args);
        };
      }
    });
    logger.info(`\n##### [CCAS Longevity] Agent ${username} ${queueName} : ************* WebRTC monitoring initialized ************** ${new Date().toISOString()}\n`);
  } catch (statsError) {
    logger.warn(`\n##### [CCAS Longevity] Agent ${username} ${queueName} : ************* WebRTC monitoring: ${statsError.message} ************** ${new Date().toISOString()}\n`);
  }

  // Check for backdrop element
  try {
    const backdropCount = await page.locator('.slds-backdrop_open, .backdrop.slds-backdrop, div[class*="backdrop"]').count();
    if (backdropCount > 0) {
      const backdropInfo = await page.evaluate(() => {
        const backdrops = Array.from(document.querySelectorAll('.slds-backdrop_open, .backdrop.slds-backdrop, div[class*="backdrop"]'));
        return backdrops.map(bd => ({
          className: bd.className,
          visible: bd.offsetParent !== null,
          zIndex: window.getComputedStyle(bd).zIndex,
          display: window.getComputedStyle(bd).display
        }));
      });
      logger.error(`\n##### [CCAS Longevity] Agent ${username} ${queueName} : ************* BACKDROP DETECTED: ${backdropCount} backdrop(s). Details: ${JSON.stringify(backdropInfo)} ************** ${new Date().toISOString()}\n`);
    } else {
      logger.info(`\n##### [CCAS Longevity] Agent ${username} ${queueName} : ************* No backdrop elements found ************** ${new Date().toISOString()}\n`);
    }
  } catch (backdropCheckError) {
    logger.warn(`\n##### [CCAS Longevity] Agent ${username} ${queueName} : ************* Could not check backdrop: ${backdropCheckError.message} ************** ${new Date().toISOString()}\n`);
  }

// Verify call is connected (optional check with shorter timeout)
try {
  await delay(500);

  // Click on Omni-Channel before checking connected icon
  try {
    // Try to click "Omni-Channel (Online)" first
    await page.locator(`xpath=${ACCESSORS.omniChannelOnline}`).waitFor({ state: 'visible', timeout: timeoutMs });
    await page.locator(`xpath=${ACCESSORS.omniChannelOnline}`).click();
    logger.info(`\n##### [CCAS] Agent ${username} ${queueName} : ************* Clicked on Omni-Channel (Online) before checking connected ************** ${new Date().toISOString()}\n`);
    await delay(1000); // Small delay for UI to update
  } catch (error) {
    // Fallback: try regular Omni-Channel button
    try {
      await page.locator(`xpath=${ACCESSORS.omniChannel}`).waitFor({ state: 'visible', timeout: timeoutMs });
      await page.locator(`xpath=${ACCESSORS.omniChannel}`).click();
      logger.info(`\n##### [CCAS] Agent ${username} ${queueName} : ************* Clicked on Omni-Channel before checking connected ************** ${new Date().toISOString()}\n`);
      await delay(1000); // Small delay for UI to update
    } catch (fallbackError) {
      logger.warn(`\n##### [CCAS] Agent ${username} ${queueName} : ************* Could not click Omni-Channel: ${fallbackError.message} - continuing to check connected ************** ${new Date().toISOString()}\n`);
    }
  }

  // Use shorter timeout (10 seconds) instead of 500 seconds
  await page.locator(`xpath=${ACCESSORS.muteButton}`).waitFor({ state: 'visible', timeout: 10000 }).catch(() => {
    // If connected icon doesn't appear, continue anyway
    logger.warn(`\n##### [CCAS] Agent ${username} ${queueName} : ************* Connected Icon not found within 10s, continuing... **************\n`);
  });
  const connectedIcon = await page.locator(`xpath=${ACCESSORS.muteButton}`).count() > 0;
  if (connectedIcon) {
    logger.info(`\n##### [CCAS] Agent ${username} ${queueName} : ************* Connected Icon is visible  **************${new Date().toISOString()}\n`);
  }

  if (process.env.screenshot || config.screenshot) {
    await page.screenshot({ path: getScreenshotPath('AcceptingIncomingCallTHB_ConnectedIcon.png') });
  }

} catch (error) {
  logger.error(`\n##### [CCAS Longevity] Agent ${username} ${queueName} : ************* Error in checking if call is connected -  ${error.message} **************\n`);
}


  // Voice session ID ([INQ-REPRO]: also returned to the caller so the hold/end log lines carry the VSID)
  let voiceSessionId = '';
  try {
    voiceSessionId = await page.evaluate(() => {
      const div = document.querySelector('div[data-target-selection-name="sfdc:RecordField.VoiceCall.VendorCallKey"]');
      if (div) {
        const span = div.querySelector('span.uiOutputText');
        return span ? span.textContent.trim() : '';
      }
      return '';
    });
    logger.info(`\n##### [CCAS Longevity] Agent ${username} ${queueName} : ************* Voice Session ID: "${voiceSessionId}" ************** ${new Date().toISOString()}\n`);
  } catch (sessionIdError) {
    logger.warn(`\n##### [CCAS Longevity] Agent ${username} ${queueName} : ************* Could not get voice session ID: ${sessionIdError.message} ************** ${new Date().toISOString()}\n`);
  }

  // Page URL
  try {
    const currentUrl = page.url();
    logger.info(`\n##### [CCAS Longevity] Agent ${username} ${queueName} : ************* Page URL: "${currentUrl}" ************** ${new Date().toISOString()}\n`);
  } catch (urlError) {
    logger.warn(`\n##### [CCAS Longevity] Agent ${username} ${queueName} : ************* Could not get page URL: ${urlError.message} ************** ${new Date().toISOString()}\n`);
  }
  return voiceSessionId;
}

// ============================================================
// HOLD THE CALL FOR A RANDOM 60–120s FROM ACCEPT, THEN LET THE AGENT END IT  ([INQ-REPRO])
// ============================================================
// Returns { voiceSessionId, endedBy } where endedBy is 'AGENT_HOLD_ELAPSED' (normal: agent
// ends the call via Close VC next), 'CUSTOMER_BEFORE_HOLD' (SIPp hung up first), or
// 'NOT_CONNECTED' (Mute button never seen, VSID unknown — exclude these from repro analysis).
async function waitForCallToEnd(page, acceptedAt, holdMs, callNo) {
  const logger = { info: console.log, warn: console.warn };
  const username = process.env.username || config.username;
  const queueName = process.env.queueName || config.queueName;
  const connectedTimeoutMs = 20000; // 20s to see in-call UI (Mute button = connected icon)
  // Agent-side hold time, anchored on the Accept CLICK (not the connected-icon).
  // We anchor on accept because sometimes the Omni-Channel widget won't open and the
  // connected icon (Mute button) is never visible — so anchoring on it would be unreliable.
  // maxCallDurationMs is the total time from Accept to agent-end = the per-call random hold.
  // The actual wait below is the REMAINING budget after the omni-click + connected-icon steps.
  const maxCallDurationMs = holdMs;
  let voiceSessionId = '';
  let connected = false;
//after accepting call omni channel will not be visible so we need to click on omni channel button to verify the call is connected
await page.locator(`xpath=${ACCESSORS.omniChannelOnline}`).waitFor({ state: 'visible', timeout: 20000 });
await page.locator(`xpath=${ACCESSORS.omniChannelOnline}`).click();
logger.info(`\n##### [CCAS Longevity] Agent ${username} ${queueName} : ************* Clicked Omni-Channel button to verify the call is connected ************** ${new Date().toISOString()}\n`);
await delay(1000);
  // Wait up to 20s for Mute button (title="Mute", slds-button_neutral = in-call control) to be visible
  const muteButtonExactXpath = '//button[@title=\'Mute\' and contains(@class,\'slds-button_neutral\')]';
  try {
    await page.locator(`xpath=${muteButtonExactXpath}`).waitFor({ state: 'visible', timeout: connectedTimeoutMs });
    logger.info(`\n##### [CCAS Longevity] Agent ${username} ${queueName} : ************* Call connected, waiting for remote end... ************** ${new Date().toISOString()}\n`);
    connected = true;
    voiceSessionId = (await verifyCallConnected(page)) || '';
  } catch (error) {
    logger.warn(`\n##### [CCAS Longevity] Agent ${username} ${queueName} : ************* Connected icon not visible (Mute button not found within ${connectedTimeoutMs / 1000}s) ************** ${new Date().toISOString()}\n`);
    //take screenshot
    await page.screenshot({ path: getScreenshotPath('WaitForCallToEnd_ConnectedIconNotVisible.png') });
    logger.info(`\n##### [CCAS Longevity] Agent ${username} ${queueName} : ************* Screenshot taken: waitForCallToEnd_ConnectedIconNotVisible.png ************** ${new Date().toISOString()}\n`);
  }
  // Compute the REMAINING wait so the total from the Accept click is always maxCallDurationMs,
  // regardless of how long the omni-click / connected-icon steps above took (or hung). If those
  // steps already burned the whole budget, remainingMs floors at 0 and we end the call now.
  const elapsedSinceAccept = Date.now() - acceptedAt;
  // Floor at 1ms, not 0: Playwright treats timeout:0 as "wait forever", which would hang the
  // call indefinitely if the budget is already spent. 1ms times out immediately → ends now.
  const remainingMs = Math.max(1, maxCallDurationMs - elapsedSinceAccept);
  logger.info(`\n##### [CCAS Longevity] Agent ${username} ${queueName} : ************* ${Math.round(elapsedSinceAccept / 1000)}s elapsed since Accept; holding ${Math.round(remainingMs / 1000)}s more (random hold ${maxCallDurationMs / 1000}s from Accept), then agent ends via Close VC ************** ${new Date().toISOString()}\n`);
  console.log(`${INQ_TAG} HOLDING call#=${callNo} user=${username} vsid=${voiceSessionId} connected=${connected} holdMs=${maxCallDurationMs} elapsedSinceAcceptMs=${elapsedSinceAccept} remainingMs=${remainingMs} ts=${new Date().toISOString()}`);

  if (!connected) {
    // Mute button was never seen. A 'detached' wait on an ABSENT element resolves instantly
    // (the known early-hangup trap — see sdb706-spec-agent-ends-call-early), which would end the
    // call seconds after accept and defeat the random hold. So just sleep out the hold here.
    await delay(remainingMs);
    logger.warn(`\n##### [CCAS Longevity] Agent ${username} ${queueName} : ************* Mute never visible; slept out ${maxCallDurationMs / 1000}s hold — agent will end call via Close VC ************** ${new Date().toISOString()}\n`);
    console.warn(`${INQ_TAG} NOT_CONNECTED call#=${callNo} user=${username} vsid=${voiceSessionId} holdMs=${maxCallDurationMs} ts=${new Date().toISOString()}`);
    return { voiceSessionId, endedBy: 'NOT_CONNECTED' };
  }

  // When call ends, in-call Mute button (title="Mute") disappears.
  // If the customer ends within the hold, we detect it here and proceed early (unexpected in this
  // scenario — SIPp is sized longer than the hold). Otherwise (timeout) the hold has elapsed and
  // the caller ends the call from the agent side via closeVCTabAfterCallEnded().
  try {
    await page.locator(`xpath=${muteButtonExactXpath}`).waitFor({ state: 'detached', timeout: remainingMs });
    logger.info(`\n##### [CCAS Longevity] Agent ${username} ${queueName} : ************* Call ended by customer (before ${maxCallDurationMs / 1000}s-from-Accept hold) ************** ${new Date().toISOString()}\n`);
    console.warn(`${INQ_TAG} CUSTOMER_ENDED_BEFORE_HOLD call#=${callNo} user=${username} vsid=${voiceSessionId} holdMs=${maxCallDurationMs} actualMs=${Date.now() - acceptedAt} ts=${new Date().toISOString()}`);
    return { voiceSessionId, endedBy: 'CUSTOMER_BEFORE_HOLD' };
  } catch (error) {
    logger.info(`\n##### [CCAS Longevity] Agent ${username} ${queueName} : ************* Random hold of ${maxCallDurationMs / 1000}s from Accept elapsed — agent will end call via Close VC ************** ${new Date().toISOString()}\n`);
    return { voiceSessionId, endedBy: 'AGENT_HOLD_ELAPSED' };
  }
}

// ============================================================
// CLOSE VC TAB (after call ended on its own) - same as CCASVoiceCall endCall close VC
// ============================================================
async function closeVCTabAfterCallEnded(page) {
  const logger = { info: console.log, warn: console.warn, error: console.error };
  const username = process.env.username || config.username;
  const timeoutMs = getNumberConfig('ccasTimeout', 50000);

  try {
    const closeVCButtons = page.locator(`xpath=${ACCESSORS.closeVC}`);
    await closeVCButtons.last().waitFor({ state: 'visible', timeout: timeoutMs });
    await closeVCButtons.last().click();
    logger.info(`\n##### [CCAS Longevity] Agent ${username} : ************* Clicked Close VC button (latest) ************** ${new Date().toISOString()}\n`);

    await delay(1000);
    try {
      await page.locator(`xpath=${ACCESSORS.endCallConfirmButton}`).waitFor({ state: 'visible', timeout: 3000 });
      await page.locator(`xpath=${ACCESSORS.endCallConfirmButton}`).click();
      logger.info(`\n##### [CCAS Longevity] Agent ${username} : ************* Confirmation popup appeared, clicked "End Call" button ************** ${new Date().toISOString()}\n`);
    } catch (confirmError) {
      logger.info(`\n##### [CCAS Longevity] Agent ${username} : ************* No confirmation popup appeared (call ended directly) ************** ${new Date().toISOString()}\n`);
    }

    logger.info(`\n##### [CCAS Longevity] Agent ${username} : ************* Closed VC tab **************\n`);
  } catch (error) {
    logger.warn(`\n##### [CCAS Longevity] Agent ${username} : ************* Error closing VC tab: ${error.message} ************** ${new Date().toISOString()}\n`);
  }
}

// ============================================================
// CLOSE LEFTOVER VC TABS (pre-flight) - ported from LoginAndCloseVCTabs.spec.js
// ============================================================
const VC_TAB_LABEL_RE = /^\s*VC-\d+/i;

async function listAllTabs(page) {
  return await page.evaluate(() => {
    const sel =
      'div[aria-label="Workspace tabs for Service Console"] ul.tabBarItems li.oneConsoleTabItem,' +
      'div[aria-label="Workspaces"] ul.tabBarItems li.oneConsoleTabItem';
    const tabs = Array.from(document.querySelectorAll(sel));
    return tabs.map((li, idx) => {
      const titleEl =
        li.querySelector('a[data-tab-name] .title') ||
        li.querySelector('.title') ||
        li.querySelector('a[data-tab-name]');
      const label = ((titleEl && titleEl.textContent) || li.innerText || '').replace(/\s+/g, ' ').trim();
      return { idx, label };
    });
  });
}

async function closeFirstVCTabInBrowser(page) {
  return await page.evaluate(() => {
    const sel =
      'div[aria-label="Workspace tabs for Service Console"] ul.tabBarItems li.oneConsoleTabItem,' +
      'div[aria-label="Workspaces"] ul.tabBarItems li.oneConsoleTabItem';
    const tabs = Array.from(document.querySelectorAll(sel));
    const VC_RE = /^\s*VC-\d+/i;
    for (const li of tabs) {
      const titleEl =
        li.querySelector('a[data-tab-name] .title') ||
        li.querySelector('.title') ||
        li.querySelector('a[data-tab-name]');
      const label = ((titleEl && titleEl.textContent) || li.innerText || '').replace(/\s+/g, ' ').trim();
      if (!VC_RE.test(label)) continue;
      const closeEl =
        li.querySelector('button.slds-button_icon.close') ||
        li.querySelector('button[title*="Close" i]') ||
        li.querySelector('button[aria-label*="Close" i]') ||
        li.querySelector('button[type="button"]') ||
        li.querySelector('div.close');
      if (closeEl) {
        try { closeEl.scrollIntoView({ block: 'nearest', inline: 'nearest' }); } catch {}
        closeEl.click();
        return { clicked: true, label };
      }
    }
    return { clicked: false };
  });
}

async function closeAllVCTabsPreflight(page) {
  const logger = { info: console.log, warn: console.warn };
  const username = process.env.username || config.username;

  await delay(getNumberConfig('vcTabsSettleMs', 5000));

  if (process.env.screenshot || config.screenshot) {
    try { await page.screenshot({ path: getScreenshotPath('BeforeClosingVCTabs.png') }); } catch {}
  }

  let allTabs = await listAllTabs(page);
  const vcTabs = allTabs.filter((t) => VC_TAB_LABEL_RE.test(t.label));
  logger.info(
    `\n##### [CCAS Longevity] Agent ${username} : Tab bar has ${allTabs.length} tab(s): ` +
      JSON.stringify(allTabs.map((t) => t.label)) +
      ` ##### ${new Date().toISOString()}\n`,
  );
  logger.info(
    `\n##### [CCAS Longevity] Agent ${username} : Detected ${vcTabs.length} VC tab(s) to close: ` +
      JSON.stringify(vcTabs.map((t) => t.label)) +
      ` ##### ${new Date().toISOString()}\n`,
  );

  if (vcTabs.length === 0) {
    logger.info(`\n##### [CCAS Longevity] Agent ${username} : No VC tabs open - nothing to do ##### ${new Date().toISOString()}\n`);
    if (process.env.screenshot || config.screenshot) {
      try { await page.screenshot({ path: getScreenshotPath('AfterClosingVCTabs.png') }); } catch {}
    }
    return;
  }

  // Service Console keeps extra VC tabs in an overflow pool. Closing a visible tab can
  // cause a hidden one to become visible, so track per-label success rather than count.
  const MAX_CLOSE_ATTEMPTS = getNumberConfig('maxCloseAttempts', 200);
  const MAX_STUCK_PER_LABEL = 3;
  let attempt = 0;
  let closedCount = 0;
  const closedLabels = [];
  let lastStuckLabel = null;
  let stuckCountForLabel = 0;

  while (attempt < MAX_CLOSE_ATTEMPTS) {
    attempt++;

    let clickResult = { clicked: false };
    try {
      clickResult = await closeFirstVCTabInBrowser(page);
    } catch (clickError) {
      logger.warn(`\n##### [CCAS Longevity] Agent ${username} : Close click failed on attempt ${attempt}: ${clickError.message} #####\n`);
    }

    if (!clickResult.clicked) {
      logger.info(`\n##### [CCAS Longevity] Agent ${username} : No VC tab found to close on attempt ${attempt} - done ##### ${new Date().toISOString()}\n`);
      break;
    }

    const targetLabel = clickResult.label;
    logger.info(`\n##### [CCAS Longevity] Agent ${username} : Clicked close on "${targetLabel}" (attempt ${attempt}) #####\n`);

    await delay(1000);

    // Auto-confirm end-call dialog when closing an in-progress VC tab.
    try {
      const confirmButton = page.locator(`xpath=${ACCESSORS.endCallConfirmButton}`);
      if (await confirmButton.isVisible({ timeout: 1500 })) {
        await confirmButton.click();
        logger.info(`\n##### [CCAS Longevity] Agent ${username} : End-call confirmation appeared on attempt ${attempt}, clicked "End Call" #####\n`);
        await delay(1000);
      }
    } catch {}

    const postTabs = await listAllTabs(page);
    const postVC = postTabs.filter((t) => VC_TAB_LABEL_RE.test(t.label));
    const targetStillPresent = postVC.some((t) => t.label === targetLabel);

    if (!targetStillPresent) {
      closedCount++;
      closedLabels.push(targetLabel);
      lastStuckLabel = null;
      stuckCountForLabel = 0;
      logger.info(
        `\n##### [CCAS Longevity] Agent ${username} : Confirmed "${targetLabel}" closed. closedSoFar=${closedCount}, currentlyVisibleVC=${postVC.length} #####\n`,
      );
      if (postVC.length === 0) break;
    } else {
      if (lastStuckLabel === targetLabel) stuckCountForLabel++;
      else { lastStuckLabel = targetLabel; stuckCountForLabel = 1; }
      logger.warn(
        `\n##### [CCAS Longevity] Agent ${username} : "${targetLabel}" still present after click (stuckCountForLabel=${stuckCountForLabel}, currentlyVisibleVC=${postVC.length}) #####\n`,
      );
      if (stuckCountForLabel >= MAX_STUCK_PER_LABEL) {
        logger.warn(
          `\n##### [CCAS Longevity] Agent ${username} : "${targetLabel}" refused to close after ${MAX_STUCK_PER_LABEL} attempts; aborting ##### ${new Date().toISOString()}\n`,
        );
        break;
      }
    }
  }

  const finalTabs = (await listAllTabs(page)).filter((t) => VC_TAB_LABEL_RE.test(t.label));
  logger.info(
    `\n##### [CCAS Longevity] Agent ${username} : Close run summary: attempts=${attempt}, closed=${closedCount}, ` +
      `closedLabels=${JSON.stringify(closedLabels)}, remainingVC=${finalTabs.length}, remainingLabels=${JSON.stringify(finalTabs.map((t) => t.label))} ##### ${new Date().toISOString()}\n`,
  );

  if (process.env.screenshot || config.screenshot) {
    try { await page.screenshot({ path: getScreenshotPath('AfterClosingVCTabs.png') }); } catch {}
  }
}

// ============================================================
// ACCEPT INCOMING CALL AND WAIT FOR IT TO END (longevity: no end-call)
// ============================================================
// Ensure the Omni-Channel utility panel is OPEN before we accept. The Accept (✓)
// button lives INSIDE this panel: it is present in the DOM but HIDDEN while the panel
// is collapsed. The utility-bar button is a TOGGLE and carries NO aria-expanded, so we
// must NOT click blindly (that just toggles an already-open panel shut). Instead drive
// off the one thing that matters: is the Accept button VISIBLE? Click only while it is
// still hidden, and stop the instant it becomes visible.
async function ensureOmniPanelOpen(page, logger, username, queueName, timeoutMs) {
  const omniBtn = page
    .locator('xpath=//div[contains(@class, "oneUtilityBarItem")]/button[.//span[text()="Omni-Channel (Online)" or text()="Omni-Channel"]]')
    .first();
  const acceptBtn = page.locator(`xpath=${ACCESSORS.acceptIncomingMessage}`).first();

  for (let attempt = 1; attempt <= 4; attempt++) {
    // If the Accept button is already visible, the panel is open — do NOT click again.
    if (await acceptBtn.isVisible().catch(() => false)) {
      logger.info(`\n##### [CCAS Longevity] Agent ${username} ${queueName} : ************* Omni-Channel panel open (Accept ✓ visible) after ${attempt - 1} click(s) ************** ${new Date().toISOString()}\n`);
      return;
    }
    // Panel appears closed (Accept hidden) — click the utility-bar button once to open it.
    if (await omniBtn.isVisible().catch(() => false)) {
      await omniBtn.click().catch(() => {});
    }
    try {
      await acceptBtn.waitFor({ state: 'visible', timeout: 4000 });
      logger.info(`\n##### [CCAS Longevity] Agent ${username} ${queueName} : ************* Omni-Channel panel opened, Accept ✓ now visible (click #${attempt}) ************** ${new Date().toISOString()}\n`);
      return;
    } catch (e) {
      // still hidden — loop and try one more open click
    }
  }
  const finalVisible = await acceptBtn.isVisible().catch(() => false);
  logger.warn(`\n##### [CCAS Longevity] Agent ${username} ${queueName} : ************* Omni-Channel panel open attempts exhausted (Accept visible=${finalVisible}) ************** ${new Date().toISOString()}\n`);
}

async function acceptIncomingCallAndWaitForEnd(page, callNo = 0) {
  // NOT-ACCEPT variant: the agent takes NO action on an offered call (no accept, no decline,
  // no inbox click, no audio). We only observe: log when the offer appeared, then wait passively
  // until it leaves the panel (Omni offer timeout / reroute) so the main loop does not count
  // the same offer twice.
  const logger = { info: console.log, warn: console.warn, error: console.error };
  const username = process.env.username || config.username;
  const queueName = process.env.queueName || config.queueName;
  const offerWaitMs = getNumberConfig('offerWaitMs', 5 * 60 * 1000);

  const offeredAt = Date.now();
  console.log(`${INQ_TAG} AGENT_NO_ACTION call#=${callNo} user=${username} offeredAtIso=${new Date(offeredAt).toISOString()} offeredAtEpochMs=${offeredAt}`);
  logger.info(`\n##### [CCAS NoAction] Agent ${username} ${queueName} : ************* Voice call offered; taking NO action (not accepting, not declining) ************** ${new Date().toISOString()}\n`);

  if (process.env.screenshot || config.screenshot) {
    try {
      await page.screenshot({ path: getScreenshotPath('NoAction_OfferShown.png') });
    } catch (e) { /* ignore */ }
  }

  const acceptBtn = page.locator(`xpath=${ACCESSORS.acceptIncomingMessage}`).first();
  const gone = await acceptBtn
    .waitFor({ state: 'hidden', timeout: offerWaitMs })
    .then(() => true, () => false);
  const endedAt = Date.now();
  console.log(`${INQ_TAG} OFFER_ENDED_NO_ACTION call#=${callNo} user=${username} offerGone=${gone} offerVisibleMs=${endedAt - offeredAt} endedAtEpochMs=${endedAt}`);
}

// ============================================================
// ENABLE MICROPHONE - Request getUserMedia to ensure fake audio is used
// ============================================================
async function enableMicrophone(page) {
  const logger = { info: console.log, warn: console.warn };
  const username = process.env.username || config.username;
  const queueName = process.env.queueName || config.queueName;
 // const pauseLength = config.agentJoinTimeout || 60000;

  console.log('🎤 Step: Enabling microphone and requesting media stream');
  logger.info(`\n##### [CCAS] Enabling microphone  ************** ${new Date().toISOString()}\n`);

  try {
    // Explicitly request getUserMedia to ensure fake audio is captured
    await page.evaluate(async () => {
      try {
        await navigator.mediaDevices.getUserMedia({ audio: true, video: false });
      } catch (error) {
        // Silently handle errors
      }
    });
  } catch (error) {
    logger.warn(`\n##### [CCAS] Error enabling microphone: ${error.message} **************\n`);
    console.warn('⚠️ Error enabling microphone:', error);
  }


  logger.info(`\n##### [CCAS] Microphone enabled ************** ${new Date().toISOString()}\n`);

  // Check for customer and agent messages after microphone is enabled
  //Wait for 40 seconds to check the messages
  await delay(40000);
  try {
    // Wait for customer message (optional, shorter timeout)
    await page.locator(`xpath=${ACCESSORS.customerFirstMessage}`).waitFor({ state: 'visible', timeout: 10000 }).catch(() => {
      logger.warn(`\n##### [CCAS] Agent ${username} ${queueName} : ************* Customer message not found within 10s, continuing... **************\n`);
    });

    // Count customer messages
    const customerMessageCount = await page.locator(`xpath=${ACCESSORS.customerFirstMessage}`).count();
    if (customerMessageCount > 0) {
      logger.info(`\n##### [CCAS] Agent ${username} ${queueName} : ************* Customer Messages found: ${customerMessageCount} **************${new Date().toISOString()}\n`);
      if (customerMessageCount > 1) {
        logger.info(`\n##### [CCAS] Agent ${username} ${queueName} : ************* Transcript is working (more than 1 message) **************\n`);
      }
    } else {
      logger.warn(`\n##### [CCAS] Agent ${username} ${queueName} : ************* Customer First Message not found  **************${new Date().toISOString()}\n`);
    }

    if (process.env.screenshot || config.screenshot) {
      await page.screenshot({ path: getScreenshotPath('AcceptingIncomingCallTHB_CustomerFirstMessage.png') });
    }

    // Wait for agent message (optional, shorter timeout)
    await page.locator(`xpath=${ACCESSORS.agentFirstMessage}`).waitFor({ state: 'visible', timeout: 10000 }).catch(() => {
      logger.warn(`\n##### [CCAS] Agent ${username} ${queueName} : ************* Agent message not found within 10s, continuing... **************\n`);
    });

    // Count agent messages
    const agentMessageCount = await page.locator(`xpath=${ACCESSORS.agentFirstMessage}`).count();
    if (agentMessageCount > 0) {
      logger.info(`\n##### [CCAS] Agent ${username} ${queueName} : ************* Agent Messages found: ${agentMessageCount} **************${new Date().toISOString()}\n`);
      if (agentMessageCount > 1) {
        logger.info(`\n##### [CCAS] Agent ${username} ${queueName} : ************* Transcript is working (more than 1 message) **************\n`);
      }
    } else {
      logger.warn(`\n##### [CCAS] Agent ${username} ${queueName} : ************* Agent First Message not found  **************${new Date().toISOString()}\n`);
    }

    if (process.env.screenshot || config.screenshot) {
      await page.screenshot({ path: getScreenshotPath('AcceptingIncomingCallTHB_AgentFirstMessage.png') });
    }

    // Capture browser console logs after call is accepted and microphone is active
    logger.info(`\n##### [CCAS] Agent ${username} ${queueName} : ************* Setting up browser console listener (after transcripts) ************** ${new Date().toISOString()}\n`);

    let browserConsoleLogCount = 0;
    const maxBrowserConsoleLogs = 3;
    const browserConsoleListener = (msg) => {
      // Log every message received for debugging
      const text = msg.text();
      const msgType = msg.type();

      if (browserConsoleLogCount >= maxBrowserConsoleLogs) {
        page.off('console', browserConsoleListener);
        return;
      }

      // Capture any console messages (log, info, warn, error, debug)
      browserConsoleLogCount++;
      logger.info(`\n##### [CCAS] Agent ${username} ${queueName} : ************* [Browser Console ${browserConsoleLogCount}/${maxBrowserConsoleLogs}] ${msgType}: ${text} ************** ${new Date().toISOString()}\n`);

      if (browserConsoleLogCount >= maxBrowserConsoleLogs) {
        page.off('console', browserConsoleListener);
        logger.info(`\n##### [CCAS] Agent ${username} ${queueName} : ************* Reached max browser console logs (${maxBrowserConsoleLogs}), removing listener ************** ${new Date().toISOString()}\n`);
      }
    };

    // Listen for browser console messages
    page.on('console', browserConsoleListener);
    logger.info(`\n##### [CCAS] Agent ${username} ${queueName} : ************* Browser console listener active, waiting for messages... ************** ${new Date().toISOString()}\n`);

    // Wait longer to capture console messages that appear after transcripts
    await delay(5000);

    // Log status
    if (browserConsoleLogCount === 0) {
      logger.info(`\n##### [CCAS] Agent ${username} ${queueName} : ************* No browser console messages captured (waited 5s, count=${browserConsoleLogCount}) ************** ${new Date().toISOString()}\n`);
    } else {
      logger.info(`\n##### [CCAS] Agent ${username} ${queueName} : ************* Captured ${browserConsoleLogCount} browser console message(s) ************** ${new Date().toISOString()}\n`);
    }

    // Always remove listener
    page.off('console', browserConsoleListener);
  } catch (error) {
    logger.warn(`\n##### [CCAS] Error checking messages: ${error.message} **************\n`);
  }
}


// ============================================================
// CONFIGURE CHROME WITH FAKE AUDIO CAPTURE
// ============================================================
// Get absolute path to audio file
// Honors the audioFile from workload metadata (relative paths resolved from repo root:
// test-plans/playwright/ -> ../.. -> repo root). Falls back to Agent_merita_audio.wav.
const audioFile = process.env.audioFile || config.audioFile || 'test-plans/test-asset/Agent_merita_audio.wav';
const audioFilePath = audioFile.startsWith('/')
  ? audioFile  // Already absolute path
  : resolve(__dirname, '..', '..', audioFile);

// Verify audio file exists
if (existsSync(audioFilePath)) {
  console.log(`✅ Audio file found: ${audioFilePath}`);
} else {
  console.warn(`⚠️ Audio file NOT found: ${audioFilePath}`);
  console.warn(`⚠️ This may cause issues with fake audio capture!`);
}

// Configure Playwright to use fake audio capture with the selected audio file
// This must be called BEFORE test.describe()
// Following FPSx pattern: audio capture and permissions configured in test script
// Same Chrome + fake audio setup as CCASVoiceCall.spec.js so calls reach the driver
test.use({
  channel: (process.env.PW_CHANNEL ?? 'chrome') || undefined, // PW_CHANNEL='' uses bundled Chromium (managed Chrome blocks DevTools)
  // Headed only when HEADED=1/true is set (for local debugging). Defaults to headless
  // so FPSX/CI runs are unaffected.
  headless: !(process.env.HEADED === '1' || process.env.HEADED === 'true'),
  permissions: ['microphone', 'camera'],
  launchOptions: {
    args: [
      '--use-fake-ui-for-media-stream',
      '--use-fake-device-for-media-stream',
      `--use-file-for-fake-audio-capture=${audioFilePath}`,
      '--allow-file-access-from-files',
      '--disable-features=IsolateOrigins,site-per-process',
      '--no-sandbox',
      '--disable-web-security',
      '--enable-experimental-web-platform-features',
      '--start-maximized',
    ],
  },
});

// ============================================================
// MAIN TEST - Longevity: keep agent online for max_duration_in_mins, accept calls, wait for end (no end-call)
// ============================================================
test.describe('CCAS Voice Longevity', () => {

  test('Agent online for configured duration; accept calls and wait until they end on their own', async ({
    page,
    context,
  }, testInfo) => {
    const maxDurationMins = getMaxDurationMins();
    const durationMs = maxDurationMins * 60 * 1000;
    test.setTimeout(durationMs + 10 * 60 * 1000); // duration + 10 min buffer

    page.setDefaultTimeout(getNumberConfig('loginWaitTimeout', 30000));
    const server = process.env.server || config.server;
    const webrtcGatewayUrl = process.env.webrtcGatewayUrl || config.webrtcGatewayUrl;

    try {
      console.log('🚀 Starting CCAS Voice Longevity test');
      console.log(`⏱️ Max duration: ${maxDurationMins} minutes (from workload metadata)`);
      console.log(`🎤 Audio file configured: ${audioFilePath}`);

      if (!server) {
        throw new Error('Server URL is required but not found in config or environment variables');
      }
      // Grant permissions for microphone, camera, notifications (normalize to origin so path is not included)
      const serverOrigin = new URL(server).origin;
      await context.grantPermissions(
        ['microphone', 'camera', 'notifications'],
        { origin: serverOrigin }
      );
      // Also grant for WebRTC gateway origin so media and notifications work when call uses gateway
      if (webrtcGatewayUrl) {
        try {
          const gatewayOrigin = new URL(webrtcGatewayUrl).origin;
          await context.grantPermissions(
            ['microphone', 'camera', 'notifications'],
            { origin: gatewayOrigin }
          );
          console.log(`✅ Permissions granted for WebRTC gateway origin: ${gatewayOrigin}`);
        } catch (e) {
          console.warn('⚠️ Could not grant permissions for gateway origin:', e.message);
        }
      }
      console.log('✅ Permissions granted for microphone, camera, notifications (server + gateway)');

      // Set up console logging to monitor getUserMedia and WebRTC (same as CCASVoiceCall)
      let consoleLogCount = 0;
      const maxConsoleLogs = 2;
      page.on('console', msg => {
        if (consoleLogCount >= maxConsoleLogs) return;
        const text = msg.text();
        if (text.includes('getUserMedia') || text.includes('RTCPeerConnection') || text.includes('mediaDevices') || text.includes('audio track') || text.includes('packetsSent') || text.includes('packetsReceived')) {
          consoleLogCount++;
          console.log(`[Browser Console] ${msg.type()}: ${text} (${consoleLogCount}/${maxConsoleLogs})`);
        }
      });

      await loginToSalesforce(page);

      // Grant notifications (and media) for the actual page origin after login (covers redirects)
      try {
        const currentOrigin = new URL(page.url()).origin;
        await context.grantPermissions(
          ['microphone', 'camera', 'notifications'],
          { origin: currentOrigin }
        );
        console.log(`✅ Permissions granted for current page origin: ${currentOrigin}`);
        // Request notification permission from the page so site settings show "Allow" instead of "Ask"
        const perm = await page.evaluate(async () => {
          if (typeof Notification !== 'undefined' && Notification.permission === 'default') {
            return await Notification.requestPermission();
          }
          return typeof Notification !== 'undefined' ? Notification.permission : 'unsupported';
        });
        console.log(`✅ Notification permission: ${perm}`);
      } catch (e) {
        console.warn('⚠️ Could not grant permissions for current origin:', e.message);
      }

      // Clean up any leftover VC- workspace tabs from prior runs before continuing.
      // Stale VC tabs can block the Omni panel and add utility-bar overflow buttons.
      await closeAllVCTabsPreflight(page);

      await openWebRTCGateway(page);
      await setOmniChannelOnline(page);

      const deadline = Date.now() + durationMs;
      let callCount = 0;

      while (Date.now() < deadline) {
        const remainingMs = deadline - Date.now();
        if (remainingMs < 60000) break; // less than 1 min left, stop waiting for new calls

        const waitInboxMs = Math.min(remainingMs - 60000, 2 * 60 * 1000); // poll up to 2 min or remaining minus 1 min
        // Race the two viable signals: legacy "Inbox (N>0)" tab label, or the more
        // reliable "N/N items" list header (this org keeps the tab label at "Inbox (0)").
        const inboxLabel = page.locator(`xpath=${ACCESSORS.inbox}`).first();
        const inboxItemCount = page.locator(`xpath=${ACCESSORS.inboxItemCount}`).first();
        const acceptBtn = page.locator(`xpath=${ACCESSORS.acceptIncomingMessage}`).first();
        try {
          await Promise.race([
            inboxLabel.waitFor({ state: 'visible', timeout: waitInboxMs }),
            inboxItemCount.waitFor({ state: 'visible', timeout: waitInboxMs }),
            acceptBtn.waitFor({ state: 'visible', timeout: waitInboxMs }),
          ]);
        } catch (e) {
          // No call in this window; keep looping until deadline so agent stays online for full duration
          console.log(`⏱️ No new call in this window; remaining: ${Math.round((deadline - Date.now()) / 1000)}s`);
          continue;
        }

        callCount++;
        console.log(`📞 Call #${callCount} received (Inbox (1)), no action...`);
        await acceptIncomingCallAndWaitForEnd(page, callCount);
      }

      console.log(`🎉 Longevity test completed. Agent was online for up to ${maxDurationMins} mins; calls offered (no action): ${callCount} date: ${new Date().toISOString()}`);
    } catch (error) {
      console.log(`❌ CCAS Voice Longevity Test Failed: ${error.message}`);
      console.error(error);
      throw error;
    }
  });
});
