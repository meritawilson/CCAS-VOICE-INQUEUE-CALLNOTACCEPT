# CCAS-Voice-Inqueue-CallNotAccept

> **Variant:** the agent goes Online and, when a call is offered, takes **no action** (neither accepts nor declines).
> It logs `[INQ-REPRO] AGENT_NO_ACTION` / `OFFER_ENDED_NO_ACTION` and waits for the offer to time out. Only the spec differs from the accept/decline versions.
> Local run: `PW_CHANNEL= HEADED=1 max_duration_in_mins=3 npx playwright test --workers=1` (set the real password in the workload JSON first).

# Inqueue-test: In-Queue prompt-not-stopped-after-agent-accept repro (SDB706 / perf06)

## Why this exists
In production, In-Queue Experience (a flow that plays async Message/Media prompts while the call waits
for a human agent) **kept playing the prompt after the human agent accepted the call**.
Earlier perf runs only measured prompt latency with IVR plus in-queue prompts, and no human agent ever
accepted. This repo drives the missing scenario: calls queue behind a full agent pool, the in-queue
prompts play, agents accept, and the prompt **must stop**.

## Scenario
| Item | Value |
|---|---|
| Org | `00Dfif000000PZV` (SDB706, `https://sdb706.perf3w.sfdc-x579t5.pc-rnd.salesforce.com/`) |
| Falcon instance / cell | `perf2-uswest2` / `thb-perf06` |
| IVR / DNIS | `+13185287390` |
| Agents | 50 human agents, made Online by FPSX/Playwright |
| Calls | 100 inbound PSTN calls (SIPp). With 100 calls and only 50 agents, half the calls queue and the in-queue prompts play. |
| Agent call-end | Per call, a **uniform-random 60–120 s hold measured from the Accept click**. After the hold the **agent** ends the call (Close VC, then End Call). |

The spec `test-plans/playwright/CCASInQueueReproSdb706.spec.js` is a copy of the
`CCASVoiceLongevitySdb706.spec.js` spec (itself byte-identical to `6kCCASInboundHA_Inb_split_1_Modified_5Min.spec.js`
apart from the sdb706 config import). Login, presence, Omni and accept logic are unchanged. Only the post-accept
hold and end changed (see "Spec changes" below).

## Files
```
test-plans/playwright/CCASInQueueReproSdb706.spec.js   spec (imports workload-metadata/CCASInQueueReproSdb706.json)
test-plans/test-asset/Agent_merita_audio.wav           fake mic audio
workload-metadata/CCASInQueueReproSdb706.json          FPSX workload (50 users, 30 min window)
user-files/00Dfif000000PZV_InQueueRepro_50users.enc    encrypted users file (NOT YET CREATED, see below)
scripts/encrypt-user-file.sh                           CSV -> .enc (uses ./public_key.pem)
keys/public_key.pem                                    sdb706/perf FPSX public key ("Key B")
sipp-scenarios/inqueue-repro-agent-bye.xml             SIPp scenario that waits for the AGENT's BYE
sipp-scenarios/inqueue-repro-dnis.csv                  SIPp -inf (DNIS +13185287390)
```

## Spec changes vs reference
- `randomCallHoldMs(minMs=60000, maxMs=120000)` picks the hold per call. You can override it with the workload
  arguments or env `callHoldMinMs` / `callHoldMaxMs`.
- `waitForCallToEnd(page, acceptedAt, holdMs, callNo)` waits out the random hold (anchored on Accept) instead of the
  reference's `(call_duration_in_mins + 1)` min cap. After that, `closeVCTabAfterCallEnded` (unchanged) ends the call from the agent side.
- If the Mute button never becomes visible, the spec now sleeps out the hold. It no longer waits for `detached`,
  because Playwright resolves `detached` instantly when the element is absent, which was the known early-hangup trap.
- `verifyCallConnected` now returns the VSID so that the log lines carry it.
- Greppable log lines (FPSX/console):
  - `[INQ-REPRO] AGENT_ACCEPTED call#= user= acceptedAtIso= acceptedAtEpochMs= holdMs= plannedEndIso=` is **the key timestamp**.
  - `[INQ-REPRO] HOLDING call#= user= vsid= connected= holdMs= ...`
  - `[INQ-REPRO] CUSTOMER_ENDED_BEFORE_HOLD ...` is unexpected and means SIPp hung up first.
  - `[INQ-REPRO] AGENT_END_CALL_START ...` / `[INQ-REPRO] CALL_ENDED ... actualAcceptToEndMs=`

## Timing contract (must nest)
```
agent hold (60-120s from accept)  <  SIPp customer wait-for-BYE (600s)  <  agent window (30 min)  <  test.setTimeout (40 min)
```
- Worst-case queue wait is about one hold plus wrap-up, roughly 3 min. Add a 2 min hold and you get about 5 min, well under the 600 s SIPp safety net.
- The spec stops taking new calls when less than 1 min of the window remains. `test.setTimeout` = window + 10 min, which covers a final 120 s hold.
- Do NOT pass a small env `max_duration_in_mins` from FPSX, because it overrides the JSON.

## Users file (ACTION REQUIRED before running)
Only **one** real PZV agent user was found locally:
`loadtest_user_1770874145199.m5dkohfosm1m@multiorgnativega.org11`. **49 more are needed.** Do not invent them, because the
`.<id>` suffix is random per user. Pull them from the org (logged in as the org admin), e.g. with SOQL:
```sql
SELECT Username FROM User
WHERE Username LIKE 'loadtest_user_%@multiorgnativega.org11' AND IsActive = true
ORDER BY Username LIMIT 50
```
Then build, verify and encrypt:
```bash
cd /Users/merita.wilson/Documents/Inqueue-test
# usernames.txt = one username per line (export from the query above)
tr -d '\r' < usernames.txt | sed '/^$/d' | awk '{print $0",123456"}' > user-files/00Dfif000000PZV_InQueueRepro_50users.csv
wc -l user-files/00Dfif000000PZV_InQueueRepro_50users.csv           # expect 50
od -c user-files/00Dfif000000PZV_InQueueRepro_50users.csv | grep -c '\\r'   # expect 0 (no stray CR)
head -c 120 user-files/00Dfif000000PZV_InQueueRepro_50users.csv | xxd   # comma straight after the email, no 0d
bash scripts/encrypt-user-file.sh user-files/00Dfif000000PZV_InQueueRepro_50users.csv   # uses ./public_key.pem (Key B)
git add user-files/00Dfif000000PZV_InQueueRepro_50users.enc && git commit -m "Add PZV 50-user .enc (Key B)"
```
`.csv` is gitignored. Only the `.enc` is committed, and the workload `users_file` keeps the `.csv` name, as in the other repos.
**Key:** the files are encrypted with the sdb706/perf FPSX key ("Key B", `MIIBIjAN...wjrkVQdPC+3...6QIDAQAB`,
copied from the `ccas-voice-call-testssdb706` repo). If FPSX reports "encrypted with the wrong key", this repo is
being validated against the Stage FPSX instead. In that case re-encrypt with Key A from
`ccas-voice-call-tests/public_key.pem`. Do not swap keys blindly.

## How to run
1. Push this repo to `main` (FPSX pulls from the private repo).
2. In FPSX, create the test from `workload-metadata/CCASInQueueReproSdb706.json` and start it.
3. Wait until **all 50 agents are Online** (agents-ready skill or Splunk) before starting SIPp.
4. Run SIPp on the EC2 generator (16 vCPU box; check `nproc`). Update the IP in the XML if the EC2 host changed:
```bash
sudo sipp -sf inqueue-repro-agent-bye.xml -inf inqueue-repro-dnis.csv \
  -l 100 -m 100 -r 1 -rp 1000 \
  -p 5090 -mp 6100 -t un -timeout 900s -timeout_error -deadcall_wait 120000 \
  -trace_stat -trace_screen -trace_err \
  -stf inqueue_repro_stat.csv -screen_file inqueue_repro_screen.log -error_file inqueue_repro_errors.log \
  16.147.148.142:5060
```
   This places 100 calls at 1 cps, with concurrency capped at 100. Each call lasts until the agent BYE (queue wait plus a 60–120 s hold), with a 600 s safety net.
   With this scenario an agent-side BYE is the expected end. The step-`recv BYE` timeout (client BYE at label 10) means the
   agent never ended that call, which counts as a failed repro call.

## Splunk: detect prompt activity after agent accept (DRAFT, UNVALIDATED)
Cluster SCRT2 (`index=distapps`, `falcon_instance=perf2-uswest2`). The accept marker is the HA leg's
`PARTICIPANT_JOINED` + `webrtc.client` on thb-voice-integration. Prompt activity is the canonical in-queue prompt events.
Set the time picker to the run window (no hardcoded earliest/latest).
```spl
index=distapps falcon_instance=perf2-uswest2 "00Dfif000000PZV"
  ( ("PARTICIPANT_JOINED" "webrtc.client")
    OR "[CORE-TO-PVA] :: REQUEST_RECEIVED | action=PROMPT"
    OR "EVENT_COMPLETED | layer=KAFKA_CONSUMER | eventType=PARTICIPANT_PROMPT_COMPLETED"
    OR "EVENT_COMPLETED | layer=KAFKA_CONSUMER | eventType=PARTICIPANT_PLAY_MEDIA_COMPLETED" )
| rex field=_raw "voiceSessionId=(?<vsid_eq>n_[0-9a-z_-]+)"
| rex field=_raw "(?:in voice session |\"VoiceSessionId\":\")(?<vsid_json>n_[0-9a-z_-]+)"
| eval voiceSessionId=coalesce(vsid_eq, vsid_json)
| where isnotnull(voiceSessionId)
| eval kind=case(match(_raw,"PARTICIPANT_JOINED") AND match(_raw,"webrtc\.client"),"agent_joined",
                 match(_raw,"REQUEST_RECEIVED \| action=PROMPT"),"prompt_request",
                 match(_raw,"PARTICIPANT_PLAY_MEDIA_COMPLETED"),"media_completed",
                 match(_raw,"PARTICIPANT_PROMPT_COMPLETED"),"prompt_completed",
                 true(),"other")
| where kind!="other"
| eventstats min(eval(if(kind="agent_joined",_time,null()))) as agent_joined_time by voiceSessionId
| where isnotnull(agent_joined_time)
| eval after_accept_ms=round((_time-agent_joined_time)*1000,0)
| stats min(agent_joined_time) as agent_joined_time
        count(eval(kind!="agent_joined" AND after_accept_ms>0)) as prompt_events_after_accept
        count(eval(kind="prompt_request" AND after_accept_ms>0)) as prompt_requests_after_accept
        max(eval(if(kind!="agent_joined",after_accept_ms,null()))) as last_prompt_ms_after_accept
        values(eval(if(kind!="agent_joined" AND after_accept_ms>0,kind,null()))) as kinds_after_accept
        by voiceSessionId
| eval agent_joined=strftime(agent_joined_time,"%Y-%m-%d %H:%M:%S.%3N %z")
| eval BUG=if(prompt_requests_after_accept>0,"PROMPT_AFTER_ACCEPT","ok")
| sort - prompt_requests_after_accept
| table voiceSessionId agent_joined BUG prompt_requests_after_accept prompt_events_after_accept last_prompt_ms_after_accept kinds_after_accept
```
How to read the results:
- A `*_COMPLETED` event a few hundred ms after join can be the in-flight prompt finishing. That is not necessarily the bug.
- A **new `REQUEST_RECEIVED | action=PROMPT` after join** is the bug signature.
- Cross-check the time against the spec's `[INQ-REPRO] AGENT_ACCEPTED acceptedAtIso=` for the same VSID (`[INQ-REPRO] HOLDING ... vsid=`).
- If the VSID rex misses on any event family, inspect one raw event and adjust the rex (VSID lives in `mdc.VoiceSessionId` on flow-action-handler events).
- Use one org per query, quoting the full 15-char org ID.
