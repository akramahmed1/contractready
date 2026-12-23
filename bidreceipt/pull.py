#!/usr/bin/env python3
"""BidReceipt ledger pipeline, Week 4. Real USAspending API data, no key, no scraping.
Re-run: python3 pull.py  (regenerates data/awards.json, data/data-quality.json and site/)
Offline: python3 pull.py --offline  (regenerates site from cached data/awards.json,
reusing the cached sample logic verbatim so pages never misdescribe the cached pull)

Bounded sample logic for a live pull, stated on every page:
- 10 NAICS codes (see NAICS below, with rationale in README.md)
- Award amount filter: $25,000 to $5,000,000, stratified into 4 amount bands
- Time period filter: 2025-01-01 to pull date (USAspending action-date window)
- Per NAICS: top 50 by amount in each band, 200 total. Stratification fixes the
  Week 3 flaw where top-200-by-amount set an effective floor near $3M and
  excluded the small-contractor-sized awards this ledger exists to show.
This is a bounded sample, not the full market.
"""
import json, html, re, urllib.request, collections, datetime, os, shutil, hashlib, statistics

BASE = os.path.dirname(os.path.abspath(__file__))
ASOF = datetime.date.today().isoformat()

# Original 5 (Week 2) plus 5 added Week 3. Rationale documented in README.md.
NAICS = {
    "541511": "Custom Computer Programming Services",
    "541512": "Computer Systems Design Services",
    "541611": "Administrative Management and General Management Consulting Services",
    "561720": "Janitorial Services",
    "236220": "Commercial and Institutional Building Construction",
    # Week 3 additions:
    "541330": "Engineering Services",
    "541519": "Other Computer Related Services",
    "561210": "Facilities Support Services",
    "561612": "Security Guards and Patrol Services",
    "237310": "Highway, Street, and Bridge Construction",
}
API = "https://api.usaspending.gov/api/v2/search/spending_by_award/"
FIELDS = ["Award ID", "Recipient Name", "Recipient UEI", "Award Amount", "Awarding Agency",
          "Awarding Sub Agency", "Start Date", "End Date", "NAICS", "Description",
          "recipient_location_city_name", "recipient_location_state_code",
          "Contract Award Type", "generated_internal_id"]

AMOUNT_MIN, AMOUNT_MAX, PER_NAICS_CAP = 25000, 5000000, 200
# Stratified bands (Week 4 sampling fix): top 50 by amount per band per NAICS.
BANDS = [(25000, 250000, 50), (250001, 1000000, 50),
         (1000001, 2500000, 50), (2500001, 5000000, 50)]
def sample_note(codes):
    bands = "; ".join(f"${lo:,}-${hi:,} top {n}" for lo, hi, n in BANDS)
    return (f"Bounded sample, not the full market: {len(codes)} NAICS codes "
            f"({', '.join(codes)}), awards ${AMOUNT_MIN:,} to ${AMOUNT_MAX:,}, "
            f"action dates from 2025-01-01 to {ASOF}, stratified by amount band per NAICS "
            f"({bands}). Within each band the largest awards are shown, so this is not a "
            f"random or complete sample.")
SAMPLE_NOTE = sample_note(list(NAICS))  # recomputed in main() from codes actually present

def clean(s):
    """Escape HTML and strip em/en dashes (house rule: zero in site/docs)."""
    s = str(s if s is not None else "")
    s = s.replace("\u2014", "-").replace("\u2013", "-").replace("\u2212", "-")
    return html.escape(s)

def pull(code, band=None):
    lo, hi, limit = band or (AMOUNT_MIN, AMOUNT_MAX, PER_NAICS_CAP)
    out = []
    for page in range(1, 2):
        body = {"filters": {"time_period": [{"start_date": "2025-01-01", "end_date": ASOF}],
                            "naics_codes": [code], "award_type_codes": ["A", "B", "C", "D"],
                            "award_amounts": [{"lower_bound": lo, "upper_bound": hi}]},
                "fields": FIELDS, "page": page, "limit": limit, "sort": "Award Amount", "order": "desc"}
        import subprocess, time
        data = None
        for attempt in range(4):
            p = subprocess.run(["curl", "-sS", "--retry", "3", "-X", "POST", API,
                                "-H", "Content-Type: application/json",
                                "-d", json.dumps(body)],
                               capture_output=True, text=True, timeout=120)
            try:
                data = json.loads(p.stdout)
                break
            except Exception:
                time.sleep(2 * (attempt + 1))
        if data is None:
            raise RuntimeError(f"USAspending pull failed for {code} band {lo}-{hi}")
        out += data.get("results", [])
        if not data.get("page_metadata", {}).get("hasNext"):
            break
    return out[:limit]

def slug(s):
    return re.sub(r'[^a-z0-9]+', '-', str(s).lower()).strip('-')[:80] or "unknown"

def money(n):
    try:
        return f"${float(n):,.0f}"
    except (TypeError, ValueError):
        return "Not reported"

def award_key(a):
    return a.get("generated_internal_id") or a.get("Award ID") or ""

def award_slug(a):
    raw = award_key(a)
    s = slug(raw)[:100]
    # Hash suffix guards against collisions after slug truncation/sanitising.
    return f"{s}-{hashlib.sha1(str(raw).encode()).hexdigest()[:8]}"

def foot():
    return f"""<footer><p>Source: USAspending.gov API (api.usaspending.gov), pulled {ASOF}. Award data can lag; Department of Defense data is delayed about 90 days. Verify every record at the official source before acting.</p>
<p>{SAMPLE_NOTE}</p>
<p>BidReceipt is an independent private service. It is not a government agency and is not affiliated with SAM.gov, USAspending, or any agency. SAM.gov registration is free at sam.gov; no one needs to pay to register. Business types and certifications shown from public records may be self-attested unless a source states otherwise; certifications are not verified in this pull and exclusions are not checked in v1. This page is information, not legal advice and not an eligibility determination.</p></footer>"""

CSS = """body{font-family:Georgia,serif;margin:0;color:#16233a;background:#faf8f3}header{background:#0e1e3a;color:#fff;padding:28px 6vw}header a{color:#d4af37;text-decoration:none}main{padding:24px 6vw;max-width:1100px;margin:auto}h1{margin:.2em 0}.gold{color:#d4af37}table{border-collapse:collapse;width:100%;background:#fff}td,th{border:1px solid #ddd;padding:8px;text-align:left;font-size:14px}th{background:#0e1e3a;color:#fff}footer{padding:20px 6vw;color:#555;font-size:13px;border-top:2px solid #d4af37}input{padding:10px;width:min(480px,90%)}select{padding:8px;margin:4px 0}textarea{width:min(720px,95%);height:180px;padding:10px}button{padding:10px 18px;background:#0e1e3a;color:#fff;border:0;cursor:pointer}.fail{color:#8b0000}.unknown{color:#8a6d00}.ok{color:#14532d}.card{background:#fff;border:1px solid #e3ddcf;padding:16px;margin:12px 0}nav.crumbs{font-size:14px;margin-bottom:12px}"""

def page(title, body, root="."):
    return f"""<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>{clean(title)} | BidReceipt</title><style>{CSS}</style></head><body>
<header><a href="{root}/index.html">BidReceipt</a> <span class="gold">Every bid decision comes with receipts.</span></header><main>{body}</main>{foot()}</body></html>"""

def award_rows(rows, root="."):
    trs = ""
    for a in rows:
        uei = a.get("Recipient UEI") or ""
        recip = (f'<a href="{root}/contractors/{clean(uei)}.html">{clean(a.get("Recipient Name"))}</a>'
                 if uei else f'{clean(a.get("Recipient Name"))} (UEI not reported)')
        agency = a.get("Awarding Agency") or ""
        agency_cell = (f'<a href="{root}/agencies/{slug(agency)}.html">{clean(agency)}</a>'
                       if agency else "Not reported")
        code = (a.get("NAICS") or {}).get("code") or ""
        naics_cell = (f'<a href="{root}/naics/{clean(code)}.html">{clean(code)}</a>' if code else "Not reported")
        trs += (f'<tr><td><a href="{root}/awards/{award_slug(a)}.html">{clean(a.get("Award ID"))}</a></td>'
                f"<td>{recip}</td><td>{money(a.get('Award Amount'))}</td><td>{agency_cell}</td>"
                f"<td>{naics_cell}</td><td>{clean(a.get('Start Date'))} to {clean(a.get('End Date'))}</td>"
                f"<td>{clean(str(a.get('Description') or '')[:160])}</td></tr>")
    return ("<table><tr><th>Award ID</th><th>Recipient</th><th>Amount</th><th>Agency</th>"
            f"<th>NAICS</th><th>Period</th><th>Description</th></tr>{trs}</table>")

def data_quality(raw, awards, duplicates_removed):
    """Flag, do not silently drop (except exact dupes). Counts written to data/data-quality.json."""
    amounts = [float(a["Award Amount"]) for a in awards
               if isinstance(a.get("Award Amount"), (int, float))]
    med = statistics.median(amounts) if amounts else 0
    # Outliers here are cap effects, not statistical tails: the top-by-amount cap
    # compresses amounts against the $5,000,000 ceiling, so flag at-cap rows and
    # any breach of the stated filter. A median-multiple rule would exceed the cap.
    dq = {
        "as_of": ASOF,
        "raw_rows_pulled": len(raw),
        "duplicates_removed_by_award_id": duplicates_removed,
        "awards_after_dedupe": len(awards),
        "missing_uei": sum(1 for a in awards if not a.get("Recipient UEI")),
        "missing_award_id": sum(1 for a in awards if not a.get("Award ID")),
        "missing_end_date": sum(1 for a in awards if not a.get("End Date")),
        "missing_start_date": sum(1 for a in awards if not a.get("Start Date")),
        "end_before_start": sum(1 for a in awards if a.get("End Date") and a.get("Start Date")
                                and a["End Date"] < a["Start Date"]),
        "already_ended_before_pull_date": sum(1 for a in awards
                                              if a.get("End Date") and a["End Date"] < ASOF),
        "missing_amount": sum(1 for a in awards if not isinstance(a.get("Award Amount"), (int, float))),
        "amount_outside_filter": sum(1 for a in awards
                                     if isinstance(a.get("Award Amount"), (int, float))
                                     and not (AMOUNT_MIN <= a["Award Amount"] <= AMOUNT_MAX)),
        "median_amount": round(med, 2),
        "min_amount_in_pull": round(min(amounts), 2) if amounts else None,
        "max_amount_in_pull": round(max(amounts), 2) if amounts else None,
        "amount_at_cap_5000000": sum(1 for a in awards
                                     if isinstance(a.get("Award Amount"), (int, float))
                                     and a["Award Amount"] >= AMOUNT_MAX),
        "missing_naics_code": sum(1 for a in awards if not (a.get("NAICS") or {}).get("code")),
        "missing_agency": sum(1 for a in awards if not a.get("Awarding Agency")),
        "missing_description": sum(1 for a in awards if not a.get("Description")),
        "missing_city_or_state": sum(1 for a in awards
                                     if not a.get("recipient_location_city_name")
                                     or not a.get("recipient_location_state_code")),
        "per_naics_counts": dict(sorted(collections.Counter(
            (a.get("NAICS") or {}).get("code") or "missing" for a in awards).items())),
        "notes": [
            "Dedupe key: generated_internal_id, falling back to Award ID. Exact dupes removed; all other flagged rows are kept and labeled, not dropped.",
            "Missing UEI: no contractor page is created; the award page shows UEI not reported and the recipient is not linked.",
            "Stale dates: already-ended and end-before-start rows are counted here; period is shown as reported on each page.",
            "Amount outliers: at-cap ($5,000,000) rows and filter breaches are counted; amounts are shown as reported. See sample_logic in data/awards.json for exactly how this pull was bounded.",
            "Certifications not verified; exclusions not checked in v1. City/state only; no points of contact, DUNS, or street addresses are pulled or shown.",
        ],
    }
    return dq

def main(offline=False):
    global ASOF, SAMPLE_NOTE
    if offline:
        # Regenerate site/DQ from the cached pull only. Used when network egress
        # is unavailable; pages keep the cached as-of date and actual NAICS present.
        cached = json.load(open(f"{BASE}/data/awards.json"))
        ASOF = cached.get("as_of") or ASOF
        raw = cached.get("awards", [])
        cached_sample_logic = cached.get("sample_logic") or ""
        print(f"OFFLINE: {len(raw)} cached awards, as_of={ASOF}")
    else:
        cached_sample_logic = ""
        raw = []
        for code in NAICS:
            rows = []
            for band in BANDS:
                rows += pull(code, band)
            print(code, len(rows))
            raw += rows
    seen = {}
    for a in raw:
        seen.setdefault(award_key(a), a)
    awards = list(seen.values())
    duplicates_removed = len(raw) - len(awards)
    present_codes = sorted({(a.get("NAICS") or {}).get("code") for a in awards if (a.get("NAICS") or {}).get("code")})
    if offline and cached_sample_logic:
        # Never let new sampling code redescribe old cached data.
        SAMPLE_NOTE = cached_sample_logic
        if "regenerated offline" not in SAMPLE_NOTE:
            SAMPLE_NOTE += (f" This build was regenerated offline from the cached pull dated {ASOF}; "
                            f"no fresh data was pulled.")
    else:
        SAMPLE_NOTE = sample_note(present_codes)
        _amts = [float(a["Award Amount"]) for a in awards if isinstance(a.get("Award Amount"), (int, float))]
        if _amts:
            SAMPLE_NOTE += f" Effective range in this pull is {money(min(_amts))} to {money(max(_amts))}."
        if offline:
            SAMPLE_NOTE += f" This build was regenerated offline from the cached pull dated {ASOF}; no fresh data was pulled."
    dq = data_quality(raw, awards, duplicates_removed)
    dq["offline_regeneration"] = offline
    dq["naics_codes_present"] = present_codes

    os.makedirs(f"{BASE}/data", exist_ok=True)
    json.dump({"as_of": ASOF, "source": "USAspending API", "count": len(awards),
               "sample_logic": SAMPLE_NOTE, "naics": {c: NAICS.get(c, "") for c in present_codes}, "offline_regeneration": offline, "awards": awards},
              open(f"{BASE}/data/awards.json", "w"), indent=1)
    json.dump(dq, open(f"{BASE}/data/data-quality.json", "w"), indent=1)

    by_uei = collections.defaultdict(list)
    by_naics = collections.defaultdict(list)
    by_agency = collections.defaultdict(list)
    for a in awards:
        if a.get("Recipient UEI"):
            by_uei[a["Recipient UEI"]].append(a)
        code = (a.get("NAICS") or {}).get("code")
        if code:
            by_naics[code].append(a)
        if a.get("Awarding Agency"):
            by_agency[a["Awarding Agency"]].append(a)

    # Clean rebuild so counts never include orphan pages from an earlier pull.
    site = f"{BASE}/site"
    if os.path.isdir(site):
        shutil.rmtree(site)
    for d in ["contractors", "naics", "agencies", "awards"]:
        os.makedirs(f"{site}/{d}", exist_ok=True)

    urls = ["/index.html"]

    # Award detail pages
    for a in awards:
        uei = a.get("Recipient UEI") or ""
        code = (a.get("NAICS") or {}).get("code") or ""
        agency = a.get("Awarding Agency") or ""
        city = (a.get("recipient_location_city_name") or "").title()
        st = a.get("recipient_location_state_code") or ""
        loc = f"{city}, {st}" if city and st else "Not reported"
        recip = (f'<a href="../contractors/{clean(uei)}.html">{clean(a.get("Recipient Name"))}</a>'
                 if uei else f'{clean(a.get("Recipient Name"))} (UEI not reported in source; no contractor page)')
        naics_cell = (f'<a href="../naics/{clean(code)}.html">NAICS {clean(code)}: {clean(NAICS.get(code, ""))}</a>'
                      if code else "Not reported")
        agency_cell = (f'<a href="../agencies/{slug(agency)}.html">{clean(agency)}</a>'
                       if agency else "Not reported")
        flags = []
        if not a.get("End Date"):
            flags.append("End date not reported in source.")
        elif a["End Date"] < ASOF:
            flags.append("End date is before the pull date; period shown as reported.")
        if a.get("End Date") and a.get("Start Date") and a["End Date"] < a["Start Date"]:
            flags.append("End date is before start date in source; shown as reported, verify at source.")
        if not uei:
            flags.append("Recipient UEI not reported in source.")
        flag_html = "".join(f"<p><strong>Data quality flag:</strong> {clean(f)}</p>" for f in flags)
        body = f"""<nav class="crumbs"><a href="../index.html">Home</a> / Award {clean(a.get('Award ID'))}</nav>
<h1>Award {clean(a.get('Award ID'))}</h1>
<div class="card"><p><strong>Recipient:</strong> {recip}</p>
<p><strong>UEI:</strong> {clean(uei) if uei else "Not reported"}</p>
<p><strong>Location:</strong> {clean(loc)} (city and state only)</p>
<p><strong>Amount:</strong> {money(a.get('Award Amount'))}</p>
<p><strong>Awarding agency:</strong> {agency_cell}</p>
<p><strong>Sub agency:</strong> {clean(a.get('Awarding Sub Agency')) or "Not reported"}</p>
<p><strong>NAICS:</strong> {naics_cell}</p>
<p><strong>Period:</strong> {clean(a.get('Start Date')) or "Not reported"} to {clean(a.get('End Date')) or "Not reported"}</p>
<p><strong>Award type:</strong> {clean(a.get('Contract Award Type')) or "Not reported"}</p>
<p><strong>Description:</strong> {clean(a.get('Description')) or "Not reported"}</p>
{flag_html}
<p><strong>Certifications:</strong> Not verified in this pull. Any business type from public records is self-attested unless SBA states otherwise.</p>
<p><strong>Exclusions:</strong> Not checked in v1. Check SAM.gov exclusions before teaming or bidding.</p></div>
<p>{SAMPLE_NOTE}</p>"""
        fn = f"{award_slug(a)}.html"
        open(f"{site}/awards/{fn}", "w").write(page(f"Award {a.get('Award ID')}", body, ".."))
        urls.append(f"/awards/{fn}")

    # Contractor pages
    for uei, rows in by_uei.items():
        r = rows[0]
        total = sum(float(x.get("Award Amount") or 0) for x in rows)
        city = (r.get("recipient_location_city_name") or "").title()
        st = r.get("recipient_location_state_code") or ""
        loc = f"{city}, {st}" if city and st else "Not reported"
        exp = [x for x in rows if "2027-01-01" <= (x.get("End Date") or "") <= "2027-12-31"]
        codes = sorted({(x.get("NAICS") or {}).get("code") for x in rows if (x.get("NAICS") or {}).get("code")})
        naics_links = ", ".join(f'<a href="../naics/{clean(c)}.html">NAICS {clean(c)}</a>' for c in codes) or "Not reported"
        agencies = sorted({x.get("Awarding Agency") for x in rows if x.get("Awarding Agency")})
        agency_links = ", ".join(f'<a href="../agencies/{slug(x)}.html">{clean(x)}</a>' for x in agencies) or "Not reported"
        body = f"""<nav class="crumbs"><a href="../index.html">Home</a> / Contractor</nav>
<h1>{clean(r.get('Recipient Name') or uei)}</h1>
<div class="card"><p><strong>UEI:</strong> {clean(uei)}</p><p><strong>Location:</strong> {clean(loc)} (city and state only)</p>
<p><strong>Awards in this ledger pull:</strong> {len(rows)} totaling {money(total)}</p>
<p><strong>Contracts ending in 2027 in this pull:</strong> {len(exp)} (recompete watch signal, verify at source)</p>
<p><strong>NAICS in this pull:</strong> {naics_links}</p>
<p><strong>Agencies in this pull:</strong> {agency_links}</p>
<p><strong>Certifications:</strong> Not verified in this pull. Any business type from public records is self-attested unless SBA states otherwise.</p>
<p><strong>Exclusions:</strong> Not checked in v1. Check SAM.gov exclusions before teaming or bidding.</p></div>
<p>{SAMPLE_NOTE}</p>
<h2>Award receipts</h2>{award_rows(rows, '..')}"""
        open(f"{site}/contractors/{uei}.html", "w").write(page(str(r.get("Recipient Name") or uei), body, ".."))
        urls.append(f"/contractors/{uei}.html")

    # NAICS pages for codes actually present in the pull
    for code in present_codes:
        name = NAICS.get(code, "")
        rows = by_naics.get(code, [])
        total = sum(float(x.get("Award Amount") or 0) for x in rows)
        body = (f'<nav class="crumbs"><a href="../index.html">Home</a> / NAICS {clean(code)}</nav>'
                f"<h1>NAICS {clean(code)}: {clean(name)}</h1>"
                f"<p>{len(rows)} awards in this pull, {money(total)} total. {SAMPLE_NOTE}</p>"
                f"{award_rows(rows, '..')}")
        open(f"{site}/naics/{code}.html", "w").write(page(f"NAICS {code}", body, ".."))
        urls.append(f"/naics/{code}.html")

    # Agency pages
    for agency, rows in by_agency.items():
        total = sum(float(x.get("Award Amount") or 0) for x in rows)
        body = (f'<nav class="crumbs"><a href="../index.html">Home</a> / Agency</nav>'
                f"<h1>{clean(agency)}</h1>"
                f"<p>{len(rows)} awards in this pull across {len(present_codes)} NAICS codes, {money(total)} total. "
                f"Bounded sample, not full agency spend. {SAMPLE_NOTE}</p>{award_rows(rows, '..')}")
        fn = f"{slug(agency)}.html"
        open(f"{site}/agencies/{fn}", "w").write(page(agency, body, ".."))
        urls.append(f"/agencies/{fn}")

    expiring = sorted([a for a in awards if "2027-01-01" <= (a.get("End Date") or "") <= "2027-12-31"],
                      key=lambda x: x.get("End Date") or "")
    naics_links = "".join(
        f'<li><a href="naics/{c}.html">NAICS {c}: {clean(NAICS.get(c, ""))}</a> ({len(by_naics.get(c, []))} awards)</li>'
        for c in present_codes)
    agency_links = "".join(
        f'<li><a href="agencies/{slug(a)}.html">{clean(a)}</a> ({len(r)} awards)</li>'
        for a, r in sorted(by_agency.items(), key=lambda kv: -len(kv[1])))
    contractor_items = "".join(
        f'<li class="c"><a href="contractors/{u}.html">{clean(r[0].get("Recipient Name") or u)}</a> ({clean(u)})</li>'
        for u, r in sorted(by_uei.items(), key=lambda kv: str(kv[1][0].get("Recipient Name") or "")))
    dq_line = (f"Data quality in this pull: {dq['raw_rows_pulled']} rows pulled, "
               f"{dq['duplicates_removed_by_award_id']} duplicates removed by award ID, "
               f"{dq['missing_uei']} missing UEI, {dq['missing_end_date']} missing end date, "
               f"{dq['already_ended_before_pull_date']} already ended before the pull date, "
               f"{dq['amount_at_cap_5000000']} awards at the $5,000,000 cap. "
               f"Full counts in data/data-quality.json in the local build.")
    body = f"""<h1>BidReceipt ledger</h1><p>Free public receipts from federal award records. {len(awards)} real awards, {len(by_uei)} contractors, {len(by_agency)} agencies, {len(present_codes)} NAICS codes. As of {ASOF}.</p>
<p>{SAMPLE_NOTE}</p><p>{clean(dq_line)}</p>
<p><a href="checker.html">Free eligibility checker v0</a>: pass, fail, or unknown on stated inputs. Unknown is not a pass.</p>
<p><input id="q" placeholder="Search contractor name or UEI" oninput="document.querySelectorAll('.c').forEach(e=>e.style.display=e.textContent.toLowerCase().includes(this.value.toLowerCase())?'':'none')"></p>
<h2>NAICS</h2><ul>{naics_links}</ul><h2>Agencies</h2><ul>{agency_links}</ul>
<h2>Contracts ending in 2027 (recompete watch, top 25 by end date)</h2>{award_rows(expiring[:25], '.')}
<h2>Contractors</h2><ul>{contractor_items}</ul>"""
    open(f"{site}/index.html", "w").write(page("Ledger", body, "."))


    # Week 4: free eligibility checker v0. Client-side only; nothing is sent
    # anywhere. Unknown-heavy by design: it can flag a fail on stated inputs,
    # but it can never issue a clean eligibility pass.
    checks = [
        ("SAM.gov registration is active through the offer due date", "Check the entity registration expiration date in SAM.gov. Registration and renewal are free at sam.gov."),
        ("UEI on the offer matches the SAM.gov entity exactly", "A mismatch between the offer UEI and the registered entity is a common avoidable rejection."),
        ("Size status under the solicitation NAICS code is confirmed", "Size is measured under the solicitation NAICS and its size standard, including affiliates. This checker does not calculate size."),
        ("Set-aside certification, if the solicitation requires one, is SBA verified and current", "Self-attested business types are not the same as an SBA certification. Mark not applicable only if no set-aside certification is required."),
        ("Exclusions checked in SAM.gov for the entity and its principals", "Check SAM.gov exclusions before bidding or teaming. This ledger does not check exclusions in v1."),
        ("Representations and certifications in SAM.gov are current", "Stale reps and certs can make an otherwise good offer ineligible."),
        ("Every mandatory eligibility attachment in the solicitation is identified", "List each required attachment from the solicitation text itself, not from a summary."),
        ("Bonding, license, or facility clearance, if required, is in hand or obtainable by the due date", "Mark not applicable only if the solicitation requires none of these."),
    ]
    rows_html = "".join(
        f'<div class="card"><label><strong>{i+1}. {clean(q)}</strong><br>'
        f'<select class="chk" data-q="{clean(q)}">'
        f'<option value="unknown" selected>Unknown / not checked</option>'
        f'<option value="meets">Meets, with evidence</option>'
        f'<option value="fails">Does not meet</option>'
        f'<option value="na">Not applicable to this solicitation</option>'
        f'</select></label><p>{clean(help_text)}</p></div>'
        for i, (q, help_text) in enumerate(checks))
    checker_body = f"""<nav class="crumbs"><a href="index.html">Home</a> / Eligibility checker</nav>
<h1>Free eligibility checker v0</h1>
<p>Answer from evidence, not memory. Unknown is the default and stays unknown until you check the source. This checker runs in your browser only; nothing you select is sent or stored. It is information, not legal advice and not an eligibility determination. Registration, certification basics, and readiness help are free from APEX Accelerators and at sam.gov.</p>
{rows_html}
<p><button onclick="runCheck()">Show verdict</button></p>
<div id="verdict" class="card"><p>No verdict yet. Every item starts as unknown.</p></div>
<h2>Copyable receipt</h2>
<textarea id="receipt" readonly>Run the checker to generate a receipt.</textarea>
<script>
function evaluate(items) {{
  var fails = items.filter(function(x) {{ return x.v === 'fails'; }});
  var unknowns = items.filter(function(x) {{ return x.v === 'unknown'; }});
  var meets = items.filter(function(x) {{ return x.v === 'meets'; }});
  var na = items.filter(function(x) {{ return x.v === 'na'; }});
  var headline;
  if (fails.length) headline = 'FAIL on stated inputs: ' + fails.length + ' item(s) do not meet. Fix or do not bid until resolved.';
  else if (unknowns.length) headline = 'INSUFFICIENT EVIDENCE: ' + unknowns.length + ' item(s) still unknown. Unknown is not a pass.';
  else headline = 'NO FAIL ON CHECKED ITEMS. This is still not an eligibility determination.';
  return {{headline: headline, fails: fails, unknowns: unknowns, meets: meets, na: na}};
}}
function runCheck() {{
  var items = Array.prototype.map.call(document.querySelectorAll('.chk'), function(s) {{
    return {{q: s.getAttribute('data-q'), v: s.value}};
  }});
  var r = evaluate(items);
  var unchecked = 'Always unchecked by this v0: size calculation with affiliates, limitations on subcontracting, responsibility determination, and any solicitation-specific clause. Those stay unknown until a human checks the solicitation text and source records.';
  document.getElementById('verdict').innerHTML = '<p><strong>' + r.headline + '</strong></p><p>' + unchecked + '</p>';
  var lines = ['BidReceipt eligibility checker v0 receipt', r.headline, ''];
  items.forEach(function(x, i) {{ lines.push((i+1) + '. [' + x.v.toUpperCase() + '] ' + x.q); }});
  lines.push('', unchecked, 'Information only, not legal advice and not an eligibility determination. SAM.gov registration is free.');
  document.getElementById('receipt').value = lines.join('\n');
}}
</script>"""
    open(f"{site}/checker.html", "w").write(page("Eligibility checker", checker_body, "."))
    urls.append("/checker.html")

    # Sitemap: paths only until a domain is purchased and cleared. Replace the
    # leading slash with the cleared https origin at deploy time; do not submit as-is.
    entries = "".join(f"  <url><loc>{clean(u)}</loc><lastmod>{ASOF}</lastmod></url>\n" for u in urls)
    sitemap = ('<?xml version="1.0" encoding="UTF-8"?>\n'
               "<!-- Local prototype: loc values are paths, not absolute URLs, because no domain "
               "is purchased or cleared yet. Prefix with the cleared https origin before any deploy. -->\n"
               '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n'
               f"{entries}</urlset>\n")
    open(f"{site}/sitemap.xml", "w").write(sitemap)

    print(f"awards={len(awards)} contractors={len(by_uei)} agencies={len(by_agency)} "
          f"naics_pages={len(present_codes)} award_pages={len(awards)} expiring2027={len(expiring)} "
          f"sitemap_entries={len(urls)}")
    print("DQ:", json.dumps(dq, indent=1))

if __name__ == "__main__":
    import sys
    main(offline="--offline" in sys.argv)
