/**
 * Copyright 2020-2026 New Relic, Inc. All rights reserved.
 * SPDX-License-Identifier: Apache-2.0
 */

import { dispatchGlobalEvent } from '../dispatch/global-event'

/* eslint no-console: ["error", { allow: ["debug"] }] */

/* GENERATED-WARNING-CODES:START -- run `npm run generate:warning-codes` after editing docs/warning-codes.md, do not hand-edit this block */
/**
 * A helper method to warn to the console with New Relic: decoration.
 *
 * `code` corresponds to an entry in
 * {@link https://github.com/newrelic/newrelic-browser-agent/blob/main/docs/warning-codes.md warning-codes.md}:
 *
 * | Code | Message |
 * |------|---------|
 * | 1 | An error occurred while setting a property of a Configurable. |
 * | 2 | An error occurred while setting a Configurable. |
 * | 3 | Setting a Configurable requires an object as input. |
 * | 4 | Setting a Configurable requires a model to set its initial properties. |
 * | 5 | An invalid session_replay.mask_selector was provided. \* will be used. |
 * | 6 | An invalid session_replay.block_selector was provided and will not be used. |
 * | 7 | An invalid session_replay.mask_input_option was provided and will not be used. |
 * | 8 | Shared context requires an object as input. |
 * | 9 | An error occurred while setting SharedContext. |
 * | 10 | Failed to read from storage API. |
 * | 11 | Failed to write to the storage API. |
 * | 12 | An obfuscation replacement rule was detected missing a "regex" value. |
 * | 13 | An obfuscation replacement rule contains a "regex" value with an invalid type (must be a string or RegExp). |
 * | 14 | An obfuscation replacement rule contains a "replacement" value with an invalid type (must be a string). |
 * | 15 | An error occurred while intercepting XHR. |
 * | 16 | Could not cast log message to string. |
 * | 17 | Could not calculate New Relic server time. Agent shutting down. |
 * | 18 | RUM call failed. Agent shutting down. |
 * | 19 | SPA scheduler is not initialized. Saved interaction is not sent! |
 * | 20 | A problem occurred when starting up session manager. This page will not start or extend any session. |
 * | 21 | Failed to initialize the agent. Could not determine the runtime environment. |
 * | 22 | Failed to initialize all enabled instrument classes (agent aborted) - |
 * | 23 | An unexpected issue occurred. |
 * | 24 | Something prevented the agent from instrumenting. |
 * | 25 | Something prevented the agent from being downloaded. |
 * | 26 | Failed to initialize instrument classes. |
 * | 27 | Downloading runtime APIs failed... |
 * | 28 | The Browser Agent is attempting to send a very large payload. This is usually tied to large amounts of custom attributes. Please check your configurations. |
 * | 29 | Failed to wrap logger: invalid argument(s). |
 * | 30 | Invalid log level. |
 * | 31 | Ignored log: Log is larger than maximum payload size. |
 * | 32 | Ignored log: Invalid message. |
 * | 33 | Session Replay Aborted. |
 * | 34 | Downloading and initializing a feature failed... |
 * | 35 | Call to agent api failed. The API is not currently initialized. |
 * | 36 | A feature is enabled but one or more dependent features have not been initialized. This may cause unintended consequences or missing data... |
 * | 37 | Invalid feature name supplied. |
 * | 38 | Call to api was made before agent fully initialized. |
 * | 39 | Failed to execute setCustomAttribute. Name must be a string type. |
 * | 40 | Failed to execute setCustomAttribute. Non-null value must be a string, number or boolean type. |
 * | 41 | Failed to execute setUserId. Non-null value must be a string type. |
 * | 42 | Failed to execute setApplicationVersion. Expected <String \| null>. |
 * | 43 | Agent not configured properly. |
 * | 44 | Invalid object passed to generic event aggregate. Missing "eventType". |
 * | 45 | An internal agent process failed to execute. |
 * | 46 | A reserved eventType was provided to recordCustomEvent(...) -- The event was not recorded. |
 * | 47 | We tried to access a stylesheet's contents but failed due to browser security. For best results, ensure that cross-domain CSS assets are decorated with "crossorigin='anonymous'" attribution or are otherwise publicly accessible. |
 * | 48 | Supplied an invalid API target. Must be an <Object> that contains valid (string) id and name properties. |
 * | 49 | Supplied API target is missing an entityGuid. Some APIs may not behave correctly without a valid entityGuid (ex. logs). |
 * | 50 | Failed to connect. Cannot allow registered API. |
 * | 51 | Container agent is not available to register with. Can not connect. |
 * | 52 | Unexpected problem encountered. There should be at least one app for harvest! |
 * | 53 | Failed to parse connect response. |
 * | 54 | An experimental feature is being used. Support can not be offered for issues. |
 * | 55 | Register API has been disabled on the container agent. |
 * | 56 | Could not find a matching entity to store data. |
 * | 57 | Failed to execute measure. Arguments must have valid types. |
 * | 58 | Failed to execute measure. Resulting duration must be non-negative. |
 * | 59 | Session replay harvested before a session trace payload could be sent. This could be problematic for replays that rely on a trace. |
 * | 60 | Session trace aborted. |
 * | 61 | Timestamps must be non-negative and end time cannot be before start time. |
 * | 62 | Timestamp must be a unix timestamp greater than the page origin time. |
 * | 63 | A single event was larger than the maximum allowed payload size. |
 * | 64 | Required globals have been mutated before being accessed by the browser agent. This can cause issues and should be avoided. |
 * | 65 | Consent API argument must be boolean or undefined. |
 * | 66 | A new agent session has started. |
 * | 67 | The "spa" feature has been deprecated and disabled. Please use/import "soft_navigations" instead for tracking of BrowserInteraction data. |
 * | 68 | API has been deregistered and can no longer be used. Call "register" API again with credentials to start over. |
 * | 69 | More than one Browser agent is running on the page. |
 * | 70 | A session replay payload failed to send and is being retried. Recording is paused during the retry period, and will resume when a successful harvest is made. Some replay activity may be missed during retry phases. |
 * | 71 | An invalid feature mode was detected and set to "off". |
 * | 72 | RegisteredIframeEntity failed to transmit API data from an iframe to window context. |
 * | 73 | RegisteredIframeEntity failed to register with window context. |
 * | 74 | RegisteredIframeEntity rejected message from unauthorized origin. |
 * | 75 | RegisteredIframeEntity rejected message with mismatched iframeInterfaceId. |
 * | 76 | Agent rejected post message, could not match with existing entity. |
 * | 77 | Agent rejected post message, could not validate origin. |
 * | 78 | RegisteredIframeEntity could not determine parent origin and will not register, to avoid trusting messages from any origin. |
 * | 79 | Unable to initialize Connector and/or Harvester. |
 * | 80 | An invalid manifest option was provided to register() and will be ignored. |
 * | 81 | Entities were detected that share a name with different IDs - This can cause multiple entities to have the same name in New Relic. |
 * | 82 | Entities were detected that share an ID with different names - This can cause your entity's name to change unexpectedly. |
 * | 83 | Invalid browser interaction detected, missing document.body |
 * | 84 | An invalid entry was provided in distributed_tracing.allowed_origins and will be ignored. |
 *
 * @param {number} code The warning code to emit, which will be used to link to the warning code documentation
 * @param {*} [secondary] Secondary data to include, usually an extra message, error or object
 * @returns
 */
/* GENERATED-WARNING-CODES:END */
export function warn (code, secondary) {
  if (typeof console.debug !== 'function') return
  console.debug(`New Relic Warning: https://github.com/newrelic/newrelic-browser-agent/blob/main/docs/warning-codes.md#${code}`, secondary)
  dispatchGlobalEvent({
    drained: null,
    type: 'data',
    name: 'warn',
    feature: 'warn',
    data: {
      code,
      secondary
    }
  })
}
