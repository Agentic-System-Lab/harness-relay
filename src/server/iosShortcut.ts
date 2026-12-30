import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { IOS_SHORTCUT_CONFIG_PATH, IOS_SHORTCUT_NAME } from '../shared/shareIntake';
import { findOnPath } from './executable';
import { runSync } from './process';
import { relayTmpDir } from './protect';
import { DATA_DIR } from './settings';

/** Magic prefix of an Apple-signed `.shortcut` archive (Apple Encrypted Archive). */
export const SIGNED_SHORTCUT_MAGIC = Buffer.from('AEA1', 'ascii');

/** Default relative path where a pre-signed universal shortcut template may be shipped. */
export const BUNDLED_SHORTCUT_FILE = join(import.meta.dirname, '..', 'web', 'public', 'shortcuts', 'send-to-harness-relay.shortcut');

function escapeXml(value: string): string {
  return value.replace(/[&<>"']/g, (ch) => {
    switch (ch) {
      case '&':
        return '&amp;';
      case '<':
        return '&lt;';
      case '>':
        return '&gt;';
      case '"':
        return '&quot;';
      default:
        return '&apos;';
    }
  });
}

function plistValue(val: unknown, indent = ''): string {
  if (typeof val === 'string') return `${indent}<string>${escapeXml(val)}</string>`;
  if (typeof val === 'boolean') return `${indent}<${val ? 'true' : 'false'}/>`;
  if (typeof val === 'number') {
    return Number.isInteger(val) ? `${indent}<integer>${val}</integer>` : `${indent}<real>${val}</real>`;
  }
  if (Array.isArray(val)) {
    if (!val.length) return `${indent}<array/>`;
    return `${indent}<array>\n${val.map((item) => plistValue(item, `${indent}  `)).join('\n')}\n${indent}</array>`;
  }
  if (val && typeof val === 'object') {
    const entries = Object.entries(val as Record<string, unknown>);
    if (!entries.length) return `${indent}<dict/>`;
    const body = entries.map(([k, v]) => `${indent}  <key>${escapeXml(k)}</key>\n${plistValue(v, `${indent}  `)}`).join('\n');
    return `${indent}<dict>\n${body}\n${indent}</dict>`;
  }
  return `${indent}<string></string>`;
}

function tokenString(template: string, attachments: Record<string, Record<string, unknown>>): Record<string, unknown> {
  return {
    WFSerializationType: 'WFTextTokenString',
    Value: {
      string: template,
      attachmentsByRange: attachments,
    },
  };
}

function tokenVar(ref: Record<string, unknown>): Record<string, unknown> {
  return {
    WFSerializationType: 'WFTextTokenAttachment',
    Value: ref,
  };
}

function actionRef(uuid: string, outputName: string, aggrandizements?: Record<string, unknown>[]): Record<string, unknown> {
  return {
    Type: 'ActionOutput',
    OutputUUID: uuid,
    OutputName: outputName,
    ...(aggrandizements ? { Aggrandizements: aggrandizements } : {}),
  };
}

function namedVarRef(name: string, aggrandizements?: Record<string, unknown>[]): Record<string, unknown> {
  return {
    Type: 'Variable',
    VariableName: name,
    ...(aggrandizements ? { Aggrandizements: aggrandizements } : {}),
  };
}

const OBJ = '\uFFFC';

/**
 * Builds the universal Apple Shortcut XML plist for "Send to Harness Relay" (Approach 1).
 *
 * Security property: this template NEVER embeds any server URL or upload token. It supports two modes:
 * 1. Pairing mode (`shortcuts://run-shortcut?name=Send%20to%20Harness%20Relay&input=text&text=<json>`):
 *    recognizes `relaySharePair: 1` JSON and saves `{ url, token }` locally into `HarnessRelay/config.json`.
 * 2. Share Sheet mode: reads `HarnessRelay/config.json`, base64-encodes each shared file, POSTs JSON
 *    to `<url>/api/share-intake` with `Authorization: Bearer <token>`, and opens the returned `openUrl`.
 */
export function buildIosShortcutPlist(): string {
  const U_PAIR_DICT = 'A1000001-1111-4111-8111-000000000001';
  const U_PAIR_VER = 'A1000001-1111-4111-8111-000000000002';
  const U_IF_PAIR = 'A1000001-1111-4111-8111-000000000003';
  const U_CONFIG_FILE = 'A1000001-1111-4111-8111-000000000004';
  const U_IF_CONFIG = 'A1000001-1111-4111-8111-000000000005';
  const U_CONFIG_DICT = 'A1000001-1111-4111-8111-000000000006';
  const U_CFG_URL = 'A1000001-1111-4111-8111-000000000007';
  const U_CFG_TOKEN = 'A1000001-1111-4111-8111-000000000008';
  const U_REPEAT = 'A1000001-1111-4111-8111-000000000009';
  const U_ITEM_NAME = 'A1000001-1111-4111-8111-00000000000A';
  const U_ITEM_EXT = 'A1000001-1111-4111-8111-00000000000B';
  const U_ITEM_B64 = 'A1000001-1111-4111-8111-00000000000C';
  const U_FILE_DICT = 'A1000001-1111-4111-8111-00000000000D';
  const U_UPLOAD_RESP = 'A1000001-1111-4111-8111-00000000000E';
  const U_RESP_DICT = 'A1000001-1111-4111-8111-00000000000F';
  const U_OPEN_URL = 'A1000001-1111-4111-8111-000000000010';
  const U_IF_OPEN = 'A1000001-1111-4111-8111-000000000011';
  const U_ERR_MSG = 'A1000001-1111-4111-8111-000000000012';
  const U_BODY_BASE = 'A1000001-1111-4111-8111-000000000013';
  const U_BODY_DICT = 'A1000001-1111-4111-8111-000000000014';

  const workflow = {
    WFWorkflowMinimumClientVersion: 1113,
    WFWorkflowMinimumClientVersionString: '1113',
    WFWorkflowClientVersion: '2605.0.5',
    WFWorkflowIcon: {
      WFWorkflowIconStartColor: 4282601983,
      WFWorkflowIconGlyphNumber: 59771,
    },
    WFWorkflowTypes: ['ActionExtension'],
    WFWorkflowHasShortcutInputVariables: true,
    WFWorkflowNoInputBehavior: {
      Name: 'WFWorkflowNoInputBehaviorAskForInput',
      Parameters: {
        ItemClass: 'WFGenericFileContentItem',
      },
    },
    WFWorkflowInputContentItemClasses: [
      'WFGenericFileContentItem',
      'WFImageContentItem',
      'WFPDFContentItem',
      'WFAVAssetContentItem',
      'WFMediaContentItem',
    ],
    WFWorkflowImportQuestions: [],
    WFWorkflowActions: [
      // 1. Check whether Shortcut Input is a pairing payload from Harness Relay PWA (`relaySharePair: 1`).
      {
        WFWorkflowActionIdentifier: 'is.workflow.actions.detect.dictionary',
        WFWorkflowActionParameters: {
          UUID: U_PAIR_DICT,
          WFInput: tokenVar({ Type: 'ExtensionInput' }),
        },
      },
      {
        WFWorkflowActionIdentifier: 'is.workflow.actions.getvalueforkey',
        WFWorkflowActionParameters: {
          UUID: U_PAIR_VER,
          WFInput: tokenVar(actionRef(U_PAIR_DICT, 'Dictionary')),
          WFDictionaryKey: 'relaySharePair',
        },
      },
      {
        WFWorkflowActionIdentifier: 'is.workflow.actions.conditional',
        WFWorkflowActionParameters: {
          GroupingIdentifier: U_IF_PAIR,
          WFControlFlowMode: 0,
          WFCondition: 4, // Equals
          WFConditionalActionString: '1',
          WFInput: {
            Type: 'Variable',
            Variable: tokenVar(
              actionRef(U_PAIR_VER, 'Dictionary Value', [
                {
                  Type: 'WFCoercionVariableAggrandizement',
                  CoercionItemClass: 'WFStringContentItem',
                },
              ]),
            ),
          },
        },
      },
      // Pairing branch: save pairing config locally inside Shortcuts/HarnessRelay/config.json.
      {
        WFWorkflowActionIdentifier: 'is.workflow.actions.documentpicker.save',
        WFWorkflowActionParameters: {
          WFInput: tokenVar({ Type: 'ExtensionInput' }),
          WFAskWhereToSave: false,
          WFFileDestinationPath: IOS_SHORTCUT_CONFIG_PATH,
          WFSaveFileOverwrite: true,
        },
      },
      {
        WFWorkflowActionIdentifier: 'is.workflow.actions.notification',
        WFWorkflowActionParameters: {
          WFNotificationActionTitle: IOS_SHORTCUT_NAME,
          WFNotificationActionBody: 'Paired with Harness Relay. You can now share files from any app.',
        },
      },
      {
        WFWorkflowActionIdentifier: 'is.workflow.actions.exit',
        WFWorkflowActionParameters: {},
      },
      {
        WFWorkflowActionIdentifier: 'is.workflow.actions.conditional',
        WFWorkflowActionParameters: {
          GroupingIdentifier: U_IF_PAIR,
          WFControlFlowMode: 2,
        },
      },

      // 2. Share Sheet branch: load paired server config from Shortcuts/HarnessRelay/config.json.
      {
        WFWorkflowActionIdentifier: 'is.workflow.actions.documentpicker.open',
        WFWorkflowActionParameters: {
          UUID: U_CONFIG_FILE,
          WFShowFilePicker: false,
          WFGetFilePath: IOS_SHORTCUT_CONFIG_PATH,
          WFFileErrorIfNotFound: false,
        },
      },
      {
        WFWorkflowActionIdentifier: 'is.workflow.actions.conditional',
        WFWorkflowActionParameters: {
          GroupingIdentifier: U_IF_CONFIG,
          WFControlFlowMode: 0,
          WFCondition: 101, // Does not have any value
          WFInput: {
            Type: 'Variable',
            Variable: tokenVar(actionRef(U_CONFIG_FILE, 'File')),
          },
        },
      },
      {
        WFWorkflowActionIdentifier: 'is.workflow.actions.alert',
        WFWorkflowActionParameters: {
          WFAlertActionTitle: IOS_SHORTCUT_NAME,
          WFAlertActionMessage:
            'Not paired yet. Open Harness Relay → Settings → Notifications → Open on another device, and tap Pair iPhone Shortcut.',
          WFAlertActionCancelButtonShown: false,
        },
      },
      {
        WFWorkflowActionIdentifier: 'is.workflow.actions.exit',
        WFWorkflowActionParameters: {},
      },
      {
        WFWorkflowActionIdentifier: 'is.workflow.actions.conditional',
        WFWorkflowActionParameters: {
          GroupingIdentifier: U_IF_CONFIG,
          WFControlFlowMode: 2,
        },
      },
      {
        WFWorkflowActionIdentifier: 'is.workflow.actions.detect.dictionary',
        WFWorkflowActionParameters: {
          UUID: U_CONFIG_DICT,
          WFInput: tokenVar(actionRef(U_CONFIG_FILE, 'File')),
        },
      },
      {
        WFWorkflowActionIdentifier: 'is.workflow.actions.getvalueforkey',
        WFWorkflowActionParameters: {
          UUID: U_CFG_URL,
          WFInput: tokenVar(actionRef(U_CONFIG_DICT, 'Dictionary')),
          WFDictionaryKey: 'url',
        },
      },
      {
        WFWorkflowActionIdentifier: 'is.workflow.actions.getvalueforkey',
        WFWorkflowActionParameters: {
          UUID: U_CFG_TOKEN,
          WFInput: tokenVar(actionRef(U_CONFIG_DICT, 'Dictionary')),
          WFDictionaryKey: 'token',
        },
      },

      // 3. Encode each shared file as `{ name, data }` (base64 without line breaks).
      {
        WFWorkflowActionIdentifier: 'is.workflow.actions.repeat.each',
        WFWorkflowActionParameters: {
          GroupingIdentifier: U_REPEAT,
          WFControlFlowMode: 0,
          WFInput: tokenVar({ Type: 'ExtensionInput' }),
        },
      },
      {
        WFWorkflowActionIdentifier: 'is.workflow.actions.properties.files',
        WFWorkflowActionParameters: {
          UUID: U_ITEM_NAME,
          WFContentItemPropertyName: 'Name',
          WFInput: tokenVar(namedVarRef('Repeat Item')),
        },
      },
      {
        WFWorkflowActionIdentifier: 'is.workflow.actions.properties.files',
        WFWorkflowActionParameters: {
          UUID: U_ITEM_EXT,
          WFContentItemPropertyName: 'File Extension',
          WFInput: tokenVar(namedVarRef('Repeat Item')),
        },
      },
      {
        WFWorkflowActionIdentifier: 'is.workflow.actions.base64encode',
        WFWorkflowActionParameters: {
          UUID: U_ITEM_B64,
          WFEncodeMode: 'Encode',
          WFBase64LineBreakMode: 'None',
          WFInput: tokenVar(namedVarRef('Repeat Item')),
        },
      },
      {
        WFWorkflowActionIdentifier: 'is.workflow.actions.dictionary',
        WFWorkflowActionParameters: {
          UUID: U_FILE_DICT,
          WFItems: {
            Value: {
              WFDictionaryFieldValueItems: [
                {
                  WFItemType: 0,
                  WFKey: tokenString('name', {}),
                  WFValue: tokenString(`${OBJ}.${OBJ}`, {
                    '{0, 1}': actionRef(U_ITEM_NAME, 'Name'),
                    '{2, 1}': actionRef(U_ITEM_EXT, 'File Extension'),
                  }),
                },
                {
                  WFItemType: 0,
                  WFKey: tokenString('data', {}),
                  WFValue: tokenString(OBJ, {
                    '{0, 1}': actionRef(U_ITEM_B64, 'Base64 Encoded'),
                  }),
                },
              ],
            },
            WFSerializationType: 'WFDictionaryFieldValue',
          },
        },
      },
      {
        WFWorkflowActionIdentifier: 'is.workflow.actions.appendvariable',
        WFWorkflowActionParameters: {
          WFVariableName: 'RelayFiles',
          WFInput: tokenVar(actionRef(U_FILE_DICT, 'Dictionary')),
        },
      },
      {
        WFWorkflowActionIdentifier: 'is.workflow.actions.repeat.each',
        WFWorkflowActionParameters: {
          GroupingIdentifier: U_REPEAT,
          WFControlFlowMode: 2,
        },
      },

      // 4. Build JSON body `{ files: RelayFiles }` via Dictionary + Set Dictionary Value (valid in iOS Shortcuts),
      //    then POST it to `<url>/api/share-intake` with Bearer token (`ShareIntakeStore.deposit` accepts either a
      //    single file object or an array so 1-file and multi-file shares both succeed).
      {
        WFWorkflowActionIdentifier: 'is.workflow.actions.dictionary',
        WFWorkflowActionParameters: {
          UUID: U_BODY_BASE,
          WFItems: {
            Value: {
              WFDictionaryFieldValueItems: [],
            },
            WFSerializationType: 'WFDictionaryFieldValue',
          },
        },
      },
      {
        WFWorkflowActionIdentifier: 'is.workflow.actions.setvalueforkey',
        WFWorkflowActionParameters: {
          UUID: U_BODY_DICT,
          WFDictionary: tokenVar(actionRef(U_BODY_BASE, 'Dictionary')),
          WFDictionaryKey: 'files',
          WFDictionaryValue: tokenVar(namedVarRef('RelayFiles')),
        },
      },
      {
        WFWorkflowActionIdentifier: 'is.workflow.actions.downloadurl',
        WFWorkflowActionParameters: {
          UUID: U_UPLOAD_RESP,
          WFURL: tokenString(`${OBJ}/api/share-intake`, {
            '{0, 1}': actionRef(U_CFG_URL, 'Dictionary Value'),
          }),
          WFHTTPMethod: 'POST',
          WFHTTPBodyType: 'File',
          WFRequestVariable: tokenVar(actionRef(U_BODY_DICT, 'Dictionary')),
          ShowHeaders: true,
          WFHTTPHeaders: {
            Value: {
              WFDictionaryFieldValueItems: [
                {
                  WFItemType: 0,
                  WFKey: tokenString('Authorization', {}),
                  WFValue: tokenString(`Bearer ${OBJ}`, {
                    '{7, 1}': actionRef(U_CFG_TOKEN, 'Dictionary Value'),
                  }),
                },
                {
                  WFItemType: 0,
                  WFKey: tokenString('Content-Type', {}),
                  WFValue: tokenString('application/json', {}),
                },
              ],
            },
            WFSerializationType: 'WFDictionaryFieldValue',
          },
        },
      },
      {
        WFWorkflowActionIdentifier: 'is.workflow.actions.detect.dictionary',
        WFWorkflowActionParameters: {
          UUID: U_RESP_DICT,
          WFInput: tokenVar(actionRef(U_UPLOAD_RESP, 'Contents of URL')),
        },
      },
      {
        WFWorkflowActionIdentifier: 'is.workflow.actions.getvalueforkey',
        WFWorkflowActionParameters: {
          UUID: U_OPEN_URL,
          WFInput: tokenVar(actionRef(U_RESP_DICT, 'Dictionary')),
          WFDictionaryKey: 'openUrl',
        },
      },
      {
        WFWorkflowActionIdentifier: 'is.workflow.actions.conditional',
        WFWorkflowActionParameters: {
          GroupingIdentifier: U_IF_OPEN,
          WFControlFlowMode: 0,
          WFCondition: 100, // Has any value
          WFInput: {
            Type: 'Variable',
            Variable: tokenVar(actionRef(U_OPEN_URL, 'Dictionary Value')),
          },
        },
      },
      {
        WFWorkflowActionIdentifier: 'is.workflow.actions.openurl',
        WFWorkflowActionParameters: {
          WFInput: tokenVar(actionRef(U_OPEN_URL, 'Dictionary Value')),
        },
      },
      {
        WFWorkflowActionIdentifier: 'is.workflow.actions.conditional',
        WFWorkflowActionParameters: {
          GroupingIdentifier: U_IF_OPEN,
          WFControlFlowMode: 1, // Otherwise
        },
      },
      {
        WFWorkflowActionIdentifier: 'is.workflow.actions.getvalueforkey',
        WFWorkflowActionParameters: {
          UUID: U_ERR_MSG,
          WFInput: tokenVar(actionRef(U_RESP_DICT, 'Dictionary')),
          WFDictionaryKey: 'error',
        },
      },
      {
        WFWorkflowActionIdentifier: 'is.workflow.actions.alert',
        WFWorkflowActionParameters: {
          WFAlertActionTitle: IOS_SHORTCUT_NAME,
          WFAlertActionMessage: tokenString(`Could not send to Harness Relay: ${OBJ}`, {
            '{33, 1}': actionRef(U_ERR_MSG, 'Dictionary Value'),
          }),
          WFAlertActionCancelButtonShown: false,
        },
      },
      {
        WFWorkflowActionIdentifier: 'is.workflow.actions.conditional',
        WFWorkflowActionParameters: {
          GroupingIdentifier: U_IF_OPEN,
          WFControlFlowMode: 2,
        },
      },
    ],
  };

  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">',
    '<plist version="1.0">',
    plistValue(workflow),
    '</plist>',
    '',
  ].join('\n');
}

/** Whether a `.shortcut` buffer carries Apple's AEA1 signed shortcut envelope. */
export function isSignedShortcutBytes(bytes: Buffer): boolean {
  return bytes.length >= SIGNED_SHORTCUT_MAGIC.length && bytes.subarray(0, SIGNED_SHORTCUT_MAGIC.length).equals(SIGNED_SHORTCUT_MAGIC);
}

/** Validates an optional external HTTPS iCloud Shortcut URL (`RELAY_IOS_SHORTCUT_URL`). */
export function validExternalShortcutUrl(raw: string | undefined): string | undefined {
  if (!raw) return undefined;
  try {
    const u = new URL(raw.trim());
    if (u.protocol !== 'https:' || u.username || u.password) return undefined;
    return u.href;
  } catch {
    return undefined;
  }
}

export interface ResolvedIosShortcut {
  signed: boolean;
  /** External HTTPS install link (for example an official iCloud Shortcut URL), when configured. */
  externalUrl?: string;
  /** Raw bytes to download at `GET /api/share-intake/shortcut` (signed AEA1 archive or unsigned XML plist). */
  bytes?: Buffer;
}

let cachedMacSigned: Buffer | undefined;

/**
 * Resolves the universal iPhone Shortcut template for download/install.
 * Priority:
 * 1. `RELAY_IOS_SHORTCUT_URL` (explicit HTTPS iCloud link).
 * 2. Bundled pre-signed `.shortcut` asset (`AEA1` header verified).
 * 3. On macOS, automatically signs the secret-free template once via `shortcuts sign --mode anyone`.
 * 4. Fallback unsigned XML plist (`signed: false`) so users/developers can sign it on macOS.
 */
export function resolveIosShortcut(
  o: {
    env?: NodeJS.ProcessEnv;
    platform?: NodeJS.Platform;
    bundledPath?: string;
    dataDir?: string;
    allowMacSign?: boolean;
  } = {},
): ResolvedIosShortcut {
  const env = o.env ?? process.env;
  const platform = o.platform ?? process.platform;
  const externalUrl = validExternalShortcutUrl(env.RELAY_IOS_SHORTCUT_URL);
  if (externalUrl) return { signed: true, externalUrl };

  const bundledPath = o.bundledPath ?? BUNDLED_SHORTCUT_FILE;
  if (existsSync(bundledPath)) {
    try {
      const bytes = readFileSync(bundledPath);
      if (isSignedShortcutBytes(bytes)) return { signed: true, bytes };
    } catch {
      /* fall through */
    }
  }

  const plistBytes = Buffer.from(buildIosShortcutPlist(), 'utf8');
  if (platform === 'darwin' && o.allowMacSign !== false) {
    if (cachedMacSigned && isSignedShortcutBytes(cachedMacSigned)) {
      return { signed: true, bytes: cachedMacSigned };
    }
    const shortcutsBin = findOnPath('shortcuts', env, platform);
    if (shortcutsBin) {
      const tmp = join(relayTmpDir(o.dataDir ?? DATA_DIR), 'ios-shortcut');
      mkdirSync(tmp, { recursive: true, mode: 0o700 });
      const unsignedPath = join(tmp, 'unsigned.shortcut');
      const signedPath = join(tmp, 'signed.shortcut');
      try {
        writeFileSync(unsignedPath, plistBytes, { mode: 0o600 });
        const plutilBin = findOnPath('plutil', env, platform);
        if (plutilBin) {
          runSync(plutilBin, ['-convert', 'binary1', unsignedPath], { timeoutMs: 10_000, env });
        }
        const res = runSync(shortcutsBin, ['sign', '--mode', 'anyone', '--input', unsignedPath, '--output', signedPath], {
          timeoutMs: 15_000,
          env,
        });
        if (res.status === 0 && existsSync(signedPath)) {
          const signed = readFileSync(signedPath);
          if (isSignedShortcutBytes(signed)) {
            cachedMacSigned = signed;
            return { signed: true, bytes: signed };
          }
        }
      } catch {
        /* fall back to unsigned plist */
      } finally {
        rmSync(unsignedPath, { force: true });
        rmSync(signedPath, { force: true });
      }
    }
  }

  return { signed: false, bytes: plistBytes };
}
