#!/usr/bin/env python3
"""Create N users in a Salesforce org via Enterprise SOAP (replicates Createuserorg3.jmx).
Per user: create User -> add to queue -> assign permission sets -> set password.
Profile / queue / permission sets are resolved BY NAME, so it works in any org.

Env (never commit): SF_HOST (My Domain URL) and either SF_SESSION_ID or SF_ADMIN_USER+SF_ADMIN_PASS.
Examples:
  python3 -I scripts/create_users.py --list
  python3 -I scripts/create_users.py --count 50 --start 401 --password 'Passw0rd123' [--supervisor]
"""
import argparse, os, re, sys, time, html, threading, urllib.request, urllib.error

NS = ('xmlns:soapenv="http://schemas.xmlsoap.org/soap/envelope/" xmlns:urn="urn:enterprise.soap.sforce.com" '
      'xmlns:urn1="urn:sobject.enterprise.soap.sforce.com" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance"')
AGENT_PSETS = ["ContactCenterAdminNativeCCaaS", "ContactCenterAgentNativeCCaaS", "ContactCenterAdmin",
               "ContactCenterAgent", "ServiceUserPsl"]
SUPERVISOR_PSETS = ["ContactCenterSupervisorNativeCCaaS", "ContactCenterSupervisor"]

DEAD = threading.Event()

def call(url, body, sid=None):
    if DEAD.is_set(): return "<faultstring>INVALID_SESSION_ID: aborted, session already dead</faultstring>"
    hdr = f"<soapenv:Header><urn:SessionHeader><urn:sessionId>{sid}</urn:sessionId></urn:SessionHeader></soapenv:Header>" if sid else ""
    xml = f'<?xml version="1.0" encoding="utf-8"?><soapenv:Envelope {NS}>{hdr}<soapenv:Body>{body}</soapenv:Body></soapenv:Envelope>'
    req = urllib.request.Request(url, xml.encode(), {"Content-Type": "text/xml;charset=utf-8", "SOAPAction": '""'})
    last = ""
    for attempt in range(6):  # retry transient network errors with backoff
        try:
            return urllib.request.urlopen(req, timeout=60).read().decode()
        except urllib.error.HTTPError as e:
            body = e.read().decode()
            if "INVALID_SESSION_ID" in body: DEAD.set()
            if e.code < 500 or "faultstring" in body: return body  # SOAP faults (bad session etc.) are not transient
            last = f"HTTP {e.code}"
        except Exception as e:  # URLError, SSL EOF, RemoteDisconnected, timeout
            last = f"{type(e).__name__}: {e}"
        time.sleep(min(2 ** attempt, 20))
    return f"<faultstring>NETWORK: {last}</faultstring>"

def tag(x, t):
    m = re.search(rf"<(?:\w+:)?{t}>([^<]*)<", x)
    return html.unescape(m.group(1)) if m else None

def query(url, sid, q):
    r = call(url, f"<urn:query><urn:queryString>{html.escape(q)}</urn:queryString></urn:query>", sid)
    if "faultstring" in r: sys.exit("QUERY FAILED: " + tag(r, "faultstring"))
    return [(tag(x, "Id"), tag(x, "Name")) for x in re.findall(r"<records.*?</records>", r, re.S)]

def create(url, sid, typ, fields):
    f = "".join(f"<{k}>{html.escape(v)}</{k}>" for k, v in fields.items())
    r = call(url, f'<urn:create><urn:sObjects xsi:type="urn1:{typ}">{f}</urn:sObjects></urn:create>', sid)
    ok = tag(r, "success") == "true"
    return ok, tag(r, "id"), (None if ok else (tag(r, "message") or tag(r, "faultstring") or r[:300]))

def create_many(url, sid, typ, rows):
    """One SOAP create call for many sObjects (max 200). Returns [(ok, id, err)] in order."""
    objs = "".join(f'<urn:sObjects xsi:type="urn1:{typ}">' + "".join(f"<{k}>{html.escape(v)}</{k}>" for k, v in r.items())
                   + "</urn:sObjects>" for r in rows)
    r = call(url, f"<urn:create>{objs}</urn:create>", sid)
    res = re.findall(r"<result>.*?</result>", r, re.S)
    if len(res) != len(rows): return [(False, None, tag(r, "faultstring") or r[:200])] * len(rows)
    return [(tag(x, "success") == "true", tag(x, "id"), tag(x, "message")) for x in res]

def main():
    p = argparse.ArgumentParser()
    p.add_argument("--count", type=int, default=1)
    p.add_argument("--start", type=int, default=400, help="first user number (LastName/Alias suffix)")
    p.add_argument("--prefix", default="Meritawil_Loadtest_user")
    p.add_argument("--org-name", default="nativeorg.com", help="username domain, as in the JMX")
    p.add_argument("--profile", default="System Administrator")
    p.add_argument("--queue", default="VoiceQueue")
    p.add_argument("--permsets", default=",".join(AGENT_PSETS), help="comma-separated PermissionSet API names")
    p.add_argument("--supervisor", action="store_true", help="also assign supervisor permission sets")
    p.add_argument("--password", default=os.environ.get("SF_NEW_PASS"))
    p.add_argument("--out", help="append created usernames to this file")
    p.add_argument("--workers", type=int, default=1, help="users created in parallel (e.g. 8)")
    p.add_argument("--only", help="comma-separated user numbers to (re)create instead of start..start+count")
    p.add_argument("--resume", help="comma-separated earlier log file(s): skip numbers already OK in range start..start+count; writes PARTIAL users to <log>.incomplete.csv for deactivate_users.py")
    p.add_argument("--list", action="store_true", help="list profiles/queues/permission sets and exit")
    a = p.parse_args()

    url = os.environ["SF_HOST"].rstrip("/") + "/services/Soap/c/50.0"
    sid = os.environ.get("SF_SESSION_ID")
    if not sid:
        r = call(url, f'<urn:login><urn:username>{html.escape(os.environ["SF_ADMIN_USER"])}</urn:username>'
                      f'<urn:password>{html.escape(os.environ["SF_ADMIN_PASS"])}</urn:password></urn:login>')
        sid = tag(r, "sessionId")
        if not sid: sys.exit("LOGIN FAILED: " + (tag(r, "faultstring") or r[:300]))
        url = re.sub(r"/services/.*", "", tag(r, "serverUrl")) + "/services/Soap/c/50.0"

    if a.list:
        for t, q in [("Profiles", "SELECT Id,Name FROM Profile"), ("Queues", "SELECT Id,Name FROM Group WHERE Type='Queue'"),
                     ("PermissionSets (API name)", "SELECT Id,Name FROM PermissionSet WHERE IsOwnedByProfile=false")]:
            print("##", t); [print("  ", i, n) for i, n in query(url, sid, q)]
        return

    q1 = lambda q, what: (query(url, sid, q) or sys.exit(f"{what} not found"))[0][0]
    profile = q1(f"SELECT Id,Name FROM Profile WHERE Name='{a.profile}'", f"profile {a.profile}")
    queue = q1(f"SELECT Id,Name FROM Group WHERE Type='Queue' AND Name='{a.queue}'", f"queue {a.queue}")
    names = [n for n in a.permsets.split(",") if n] + (SUPERVISOR_PSETS if a.supervisor else [])
    inlist = ",".join(f"'{n}'" for n in names)
    found = {n: i for i, n in query(url, sid, f"SELECT Id,Name FROM PermissionSet WHERE Name IN ({inlist})")}
    for n in names:
        if n not in found: print(f"WARN permission set {n} not found, skipping")
    psets = [(n, found[n]) for n in names if n in found]
    print(f"profile={a.profile} queue={a.queue} permsets={[n for n,_ in psets]}")

    from concurrent.futures import ThreadPoolExecutor
    lock = threading.Lock(); stats = {"good": 0}

    def make(n):
        try: make2(n)
        except Exception as e:
            with lock: print(f"[{n}] ERROR {type(e).__name__}: {e}", flush=True)

    def make2(n):
        if DEAD.is_set(): raise RuntimeError("session expired - aborted (resume with --only/--start and a fresh session)")
        ts = int(time.time() * 1000)
        uname = f"{a.prefix}_{ts}_{n}@{a.org_name}"
        ok, uid, err = create(url, sid, "User", {
            "Username": uname, "LastName": str(n), "FirstName": a.prefix,
            "Email": f"{a.prefix}{n}_{ts}@{a.org_name}", "Alias": f"v{n}"[:8],
            "TimeZoneSidKey": "America/Los_Angeles", "LocaleSidKey": "en_US",
            "EmailEncodingKey": "ISO-8859-1", "LanguageLocaleKey": "en_US", "ProfileId": profile})
        if not ok:
            with lock: print(f"[{n}] create user FAIL {err}", flush=True)
            return
        fails = []
        ok, _, err = create(url, sid, "GroupMember", {"UserOrGroupId": uid, "GroupId": queue})
        if not ok: fails.append(f"queue: {err}")
        for (name, _), (ok, _, err) in zip(psets, create_many(url, sid, "PermissionSetAssignment",
                [{"AssigneeId": uid, "PermissionSetId": pid} for _, pid in psets])):
            if not ok: fails.append(f"{name}: {err}")
        if a.password:
            r = call(url, f"<urn:setPassword><urn:userId>{uid}</urn:userId><urn:password>{html.escape(a.password)}</urn:password></urn:setPassword>", sid)
            if "setPasswordResponse" not in r: fails.append("password: " + (tag(r, "message") or tag(r, "faultstring") or r[:200]))
        with lock:
            print(f"[{n}] {uid} {uname} {'OK' if not fails else 'PARTIAL ' + '; '.join(fails)}", flush=True)
            stats["good"] += not fails
            if a.out: open(a.out, "a").write(f"{uname},{uid}\n")

    with ThreadPoolExecutor(max_workers=max(1, a.workers)) as ex:
        nums = [int(x) for x in a.only.split(",")] if a.only else list(range(a.start, a.start + a.count))
        if a.resume:
            done, bad = set(), []
            for lf in a.resume.split(","):
                t = open(lf).read()
                done |= {int(m) for m in re.findall(r"^\[(\d+)\] \w+ \S+ OK$", t, re.M)}
                bad += [(u, n) for _, u, n in re.findall(r"^\[(\d+)\] (005\w+) (\S+) PARTIAL", t, re.M)]
                if bad: open(lf + ".incomplete.csv", "w").write("".join(f"{u},{n}\n" for u, n in bad))
            nums = [n for n in nums if n not in done]
            print(f"resume: {len(done)} already OK, {len(nums)} to create, {len(bad)} incomplete users (deactivate them)")
        list(ex.map(make, nums))
    print(f"done: {stats['good']}/{len(nums)} fully OK")

main()
