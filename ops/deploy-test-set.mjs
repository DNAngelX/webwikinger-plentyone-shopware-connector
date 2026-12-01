// SPDX-License-Identifier: GPL-3.0-only

import { readFile } from 'node:fs/promises';
import { chromium } from 'playwright';

const manifest = JSON.parse(await readFile(new URL('../plugin.json', import.meta.url), 'utf8'));
const expectedSetName = required('PLENTY_TEST_SET_NAME');
const setId = Number(required('PLENTY_TEST_SET_ID'));
const plentyId = required('PLENTY_ID');
const repositoryUrl = required('PLENTY_GIT_URL').replace(/\.git$/, '');
const branch = process.env.PLENTY_GIT_BRANCH ?? 'main';
if (!/^[1-9]\d+$/.test(plentyId) || !Number.isSafeInteger(setId) || setId < 1
    || !/^https:\/\/github\.com\/[A-Za-z0-9._-]+\/[A-Za-z0-9._-]+$/.test(repositoryUrl)
    || !/^[A-Za-z0-9._/-]+$/.test(branch)) {
    throw new Error('Invalid PlentyONE or repository configuration');
}
const origin = 'https://p' + plentyId + '.my.plentysystems.com';
const gitPath = '/plenty/terra/plugins/git-new/overview';
const setPath = '/plenty/terra/plugins/plugin-sets/sets/' + setId;

function required(key) {
    const value = process.env[key];
    if (!value) throw new Error('Missing ' + key);
    return value;
}

function buildDiagnostics(page) {
    let latest = null;
    let previousStart;
    page.on('request', request => {
        if (request.method() === 'POST' && new URL(request.url()).pathname === '/rest/plugin_sets/' + setId + '/plugins/build') {
            previousStart = latest?.startTime ?? null;
        }
    });
    page.on('response', async response => {
        if (new URL(response.url()).pathname !== '/plugin-build/status' || !response.ok()) return;
        const status = await response.json().catch(() => null);
        if (typeof status?.startTime === 'string' && (latest === null || status.startTime >= latest.startTime)) latest = status;
    });
    return () => {
        if (previousStart === undefined || !latest || latest.startTime === previousStart) return;
        const stages = Object.entries(latest?.stepsStatus ?? {}).filter(([name, value]) =>
            value === 'failed' && /^[a-zA-Z0-9]+$/.test(name)).map(([name]) => name);
        if (stages.length) console.error('Failed test build stages:', stages.join(', '));
        try {
            const report = JSON.parse(latest?.buildErrors?.allowedCalls ?? '[]');
            const errors = Array.isArray(report) ? report.filter(row => row?.plugin === manifest.name)
                .flatMap(row => Array.isArray(row.code_errors) ? row.code_errors : []) : [];
            for (const { file, line, msg } of errors.slice(0, 10)) {
                if (/^[A-Za-z0-9_.-]+\.php$/.test(file ?? '') && Number.isInteger(line) && /^[A-Za-z0-9 _.-]{1,140}$/.test(msg ?? '')
                    && !/password|secret|token|credential/i.test(msg)) {
                    console.error(file + ':' + line, msg);
                }
            }
        } catch {
            // Some build failures report only a stage name.
        }
    };
}

async function api(page, path, method = 'GET', body) {
    return page.evaluate(async ({ path, method, body }) => {
        const headers = { Accept: 'application/json' };
        const access = localStorage.getItem('accessToken');
        if (access) headers.Authorization = 'Bearer ' + access;
        const params = { method, headers, redirect: 'error', cache: 'no-store' };
        if (body !== undefined) {
            headers['Content-Type'] = 'application/json';
            params.body = JSON.stringify(body);
        }
        const response = await fetch('/rest/' + path, params);
        const data = await response.json().catch(() => null);
        // Git registry responses include credentials metadata and webhook keys.
        if (path === 'git' && Array.isArray(data)) {
            return { status: response.status, data: data.map(row => ({
                remoteUrl: row.remoteUrl,
                branch: row.branch,
                pluginId: row.plugin?.id,
                pluginName: row.plugin?.name,
            })) };
        }
        return { status: response.status, data };
    }, { path, method, body });
}

async function assertDetachedSet(page) {
    const reply = await api(page, 'plugin_sets');
    const set = Array.isArray(reply.data) ? reply.data.find(item => Number(item.id) === setId) : null;
    if (reply.status !== 200 || set?.name !== expectedSetName || !Array.isArray(set.webstores) || set.webstores.length) {
        throw new Error('Target set is missing, renamed, or linked to a client');
    }
}

async function dialogButton(dialog, pattern) {
    const position = await dialog.locator('button').evaluateAll((buttons, pattern) => {
        const re = new RegExp(pattern, 'i');
        return buttons.findIndex(button => button.getClientRects().length && re.test(button.innerText.trim()));
    }, pattern);
    if (position < 0) throw new Error('Expected dialog action is unavailable');
    return dialog.locator('button').nth(position);
}

async function login(page) {
    await page.goto('https://app.plentyone.com/login', { waitUntil: 'domcontentloaded' });
    await page.getByRole('button', { name: /mit PlentyID und Benutzernamen anmelden/i }).click();
    await page.locator('input[name=pid]').fill(plentyId);
    await page.locator('input[name=username]').fill(required('PLENTY_USER'));
    await page.locator('input[name=password]').fill(required('PLENTY_PASSWORD'));
    await page.getByRole('button', { name: 'Anmelden', exact: true }).click();
    await page.waitForURL(url => url.origin === origin && url.pathname.startsWith('/plenty/terra/'), { timeout: 35000 });
}

async function getRepository(page) {
    const registry = await api(page, 'git');
    if (registry.status !== 200 || !Array.isArray(registry.data)) throw new Error('Git registry unavailable');
    const exact = registry.data.filter(row => row.pluginName === manifest.name);
    if (exact.length > 1 || exact.some(row => row.remoteUrl?.replace(/\.git$/, '') !== repositoryUrl)) {
        throw new Error('Plugin name or Git source conflict');
    }
    return exact[0];
}

async function registerRepository(page) {
    let source = await getRepository(page);
    if (source) return source;
    await page.locator('button').filter({ hasText: /^add$/ }).first().click();
    const dialog = page.getByRole('dialog').last();
    const publicSwitch = dialog.getByRole('switch');
    if (await publicSwitch.getAttribute('aria-checked') !== 'true') await publicSwitch.click();
    const fields = dialog.locator('input').filter({ visible: true });
    await fields.nth(0).fill(repositoryUrl);
    await fields.nth(1).fill(branch);
    await fields.nth(1).press('Tab');
    const response = page.waitForResponse(item =>
        new URL(item.url()).pathname === '/rest/git' && item.request().method() === 'POST',
    { timeout: 65000 });
    await (await dialogButton(dialog, '^(Speichern|Repository hinzufügen)$')).click();
    if (!(await response).ok()) throw new Error('PlentyONE rejected the public Git repository');
    source = await getRepository(page);
    if (!source?.pluginId) throw new Error('Git repository registered without a plugin ID');
    return source;
}

async function preparePlugin(page, source) {
    await page.goto(origin + setPath, { waitUntil: 'domcontentloaded' });
    await page.getByText(expectedSetName, { exact: true }).filter({ visible: true }).first().waitFor();
    await assertDetachedSet(page);
    const row = page.locator('tr').filter({ hasText: /webwikinger\s*shopware/i }).first();
    await page.getByText('Installiert', { exact: true }).filter({ visible: true }).first().waitFor();
    if (!await row.isVisible()) {
        const reply = await api(page, 'plugin_sets/' + setId + '/plugins/' + source.pluginId + '/install_git_plugin',
            'POST', { branch });
        if (reply.status !== 200) throw new Error('Git install failed with HTTP ' + reply.status);
        await page.reload({ waitUntil: 'domcontentloaded' });
        await row.waitFor({ timeout: 25000 });
    }
    const cells = row.locator('td');
    const installedRef = (await cells.nth(2).innerText()).trim();
    if (installedRef !== branch && installedRef !== 'refs/heads/' + branch) {
        throw new Error('Installed Git branch differs from the requested branch');
    }
    const active = row.getByRole('switch');
    if (await active.getAttribute('aria-checked') !== 'true') {
        const updated = page.waitForResponse(item =>
            new URL(item.url()).pathname === '/rest/plugin_sets/' + setId + '/plugins/' + source.pluginId
            && item.request().method() === 'PUT');
        await active.click();
        if (!(await updated).ok()) throw new Error('PlentyONE could not activate the test plugin');
    }
    return row;
}

async function build(page, source) {
    await assertDetachedSet(page);
    const buildPath = 'plugin_sets/' + setId + '/plugins/build';
    const installedPath = 'plugin_sets/' + setId + '/plugins';
    const deployedVersion = async () => {
        const reply = await api(page, installedPath);
        if (reply.status !== 200 || !Array.isArray(reply.data)) return null;
        const plugin = reply.data.find(item => Number(item.id) === source.pluginId && item.name === manifest.name);
        return plugin?.activeProductive === true ? plugin.version : null;
    };
    const before = await api(page, buildPath);
    if (before.status !== 200) throw new Error('Test build status unavailable');
    const previousBuild = before.data?.productive ?? {};
    if (await deployedVersion() === manifest.version && process.env.PLENTY_REBUILD !== '1'
        && previousBuild.in_progress === false && previousBuild.failed === false) {
        console.log('Version', manifest.version, 'was already deployed in test set', setId);
        return;
    }
    if (previousBuild.in_progress === true) throw new Error('A test build is already in progress');
    const errorBanner = page.getByText(/Es gab ein Problem beim Bereitstellen des Plugin-Sets/).filter({ visible: true }).first();
    let sawClearBanner = !await errorBanner.isVisible();
    const progress = page.waitForResponse(item =>
        new URL(item.url()).pathname === '/rest/plugin_sets/' + setId + '/plugins/build'
        && item.request().method() === 'POST',
    { timeout: 65000 });
    await page.locator('button').filter({ hasText: /^backup$/ }).first().click();
    const dialog = page.getByRole('dialog').last();
    if (await dialog.isVisible()) {
        const check = dialog.getByRole('checkbox');
        if (await check.isVisible()) await check.check();
        await assertDetachedSet(page);
        await (await dialogButton(dialog, '^Bereitstellen$')).click();
    }
    if (!(await progress).ok()) throw new Error('PlentyONE did not start the test build');

    const deadline = Date.now() + 240000;
    let sawProgress = false;
    while (Date.now() < deadline) {
        if (await errorBanner.isVisible()) {
            if (sawClearBanner) throw new Error('PlentyONE reported an error. Open build details in the test set.');
        } else {
            sawClearBanner = true;
        }
        const status = await api(page, buildPath);
        const current = status.data?.productive;
        if (status.status === 200 && current) {
            sawProgress ||= current.in_progress === true;
            const changed = sawProgress || current.id !== previousBuild.id
                || current.build_at !== previousBuild.build_at;
            if (changed && current.in_progress === false) {
                if (current.failed || current.error) {
                    throw new Error('PlentyONE reported an error. Open build details in the test set.');
                }
                const value = await deployedVersion();
                if (value === manifest.version) {
                    console.log('Deployed version', value, 'in test set', setId);
                    return;
                }
            }
        }
        await page.waitForTimeout(5000);
    }
    throw new Error('Deployment was not confirmed before the status check deadline');
}

const browser = await chromium.launch({
    ...(process.env.PLENTY_CHROME_PATH ? { executablePath: process.env.PLENTY_CHROME_PATH } : {}),
});
let reportBuildDiagnostics;
try {
    const page = await browser.newPage({ locale: 'de-DE', viewport: { width: 1536, height: 960 } });
    reportBuildDiagnostics = buildDiagnostics(page);
    await login(page);
    await page.goto(origin + gitPath, { waitUntil: 'domcontentloaded' });
    await page.getByText('Webhook-Token', { exact: true }).first().waitFor();
    await assertDetachedSet(page);
    const source = await registerRepository(page);
    await preparePlugin(page, source);
    await build(page, source);
} catch (error) {
    reportBuildDiagnostics?.();
    const message = error.constructor === Error && /^[ A-Za-z0-9.-]{1,160}$/.test(error.message)
        ? error.message : error.name;
    process.stderr.write('Test deployment stopped: ' + message + '\n');
    process.exitCode = 1;
} finally {
    await browser.close();
}
