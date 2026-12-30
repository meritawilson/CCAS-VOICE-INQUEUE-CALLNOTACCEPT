#!/usr/bin/env python3
"""Deactivate users (Salesforce can't delete them). Input: CSV with user id in the first column or 'username,id'.
Env: SF_HOST, SF_SESSION_ID.  Usage: python3 -I scripts/deactivate_users.py users.csv [--dry-run]"""
import os, re, sys, html, urllib.request, urllib.error
ids = [re.search(r"005\w{12,15}", l).group(0) for l in open(sys.argv[1]) if re.search(r"005\w{12,15}", l)]
url = os.environ["SF_HOST"].rstrip("/") + "/services/Soap/c/50.0"; sid = os.environ["SF_SESSION_ID"]
if "--dry-run" in sys.argv: sys.exit(f"{len(ids)} users would be deactivated")
for i in range(0, len(ids), 200):
    objs = "".join(f'<urn:sObjects xsi:type="urn1:User"><urn1:Id>{u}</urn1:Id><IsActive>false</IsActive></urn:sObjects>' for u in ids[i:i+200])
    xml = ('<?xml version="1.0"?><soapenv:Envelope xmlns:soapenv="http://schemas.xmlsoap.org/soap/envelope/" xmlns:urn="urn:enterprise.soap.sforce.com" '
           'xmlns:urn1="urn:sobject.enterprise.soap.sforce.com" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">'
           f'<soapenv:Header><urn:SessionHeader><urn:sessionId>{sid}</urn:sessionId></urn:SessionHeader></soapenv:Header>'
           f'<soapenv:Body><urn:update>{objs}</urn:update></soapenv:Body></soapenv:Envelope>')
    rq = urllib.request.Request(url, xml.encode(), {"Content-Type": "text/xml;charset=utf-8", "SOAPAction": '""'})
    try: r = urllib.request.urlopen(rq, timeout=120).read().decode()
    except urllib.error.HTTPError as e: r = e.read().decode()
    if "faultstring" in r: sys.exit("FAILED: " + re.search(r"<faultstring>([^<]*)", r).group(1)[:200])
    res = re.findall(r"<result>.*?</result>", r, re.S)
    ok = sum("<success>true</success>" in x for x in res)
    print(f"batch {i//200+1}: {ok}/{len(res)} deactivated")
    for x in res:
        if "<success>false" in x: print("  FAIL", re.search(r"<message>([^<]*)", x).group(1))
