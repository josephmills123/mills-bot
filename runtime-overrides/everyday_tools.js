"use strict";
const fs = require("fs");
const path = require("path");
const config = require("./config");
const USER_AGENT = "UnknownTech-Mills/1.0 (+https://eunknowntech.com)";
const EMAIL_RE = /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/ig;
const PHONE_RE = /\+?\d[\d\s().-]{6,}\d/g;
function clean(value, max = 300) { return String(value || "").replace(/\s+/g, " ").trim().slice(0, max); }
function decode(value) {
  return String(value || "").replace(/&amp;/g, "&").replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCharCode(parseInt(n, 16))).replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n)));
}
function absoluteUrl(base, value) { try { return new URL(value, base).href; } catch { return ""; } }
async function request(url, options = {}, timeout = 12000) {
  const response = await fetch(url, { ...options, headers: { "user-agent": USER_AGENT, "accept": "text/html,application/json;q=0.9,*/*;q=0.5", ...(options.headers || {}) }, signal: AbortSignal.timeout(timeout), redirect: "follow" });
  if (!response.ok) throw new Error("HTTP " + response.status + " from " + new URL(url).hostname);
  return response;
}
async function requestJson(url, options, timeout) { return (await request(url, options, timeout)).json(); }
function extractContacts(html) {
  const source = decode(String(html || "").replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, " ").replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, " "));
  const emails = new Set();
  for (const match of source.matchAll(EMAIL_RE)) {
    const email = match[0].replace(/[),.;:]+$/, "").toLowerCase();
    if (!/\.(png|jpe?g|gif|svg|webp|css|js)$/i.test(email) && !/example\.com|domain\.com|email\.com/.test(email)) emails.add(email);
  }
  const phones = new Set();
  for (const match of source.matchAll(/tel:([^"'? >]+)/gi)) {
    const phone = decodeURIComponent(match[1]).replace(/[^\d+]/g, "");
    if (phone.replace(/\D/g, "").length >= 10) phones.add(phone);
  }
  for (const match of source.matchAll(PHONE_RE)) {
    const digits = match[0].replace(/\D/g, "");
    if (digits.length >= 8 && digits.length <= 15) phones.add(match[0].trim());
  }
  return { emails: [...emails].slice(0, 8), phones: [...phones].slice(0, 8) };
}
function htmlLinks(html, base) {
  const links = [];
  for (const match of String(html || "").matchAll(/<a\b[^>]*href=["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi)) {
    const href = absoluteUrl(base, decode(match[1]));
    const label = clean(decode(match[2].replace(/<[^>]+>/g, " ")), 120);
    if (href && /^https?:/i.test(href)) links.push({ href, label });
  }
  return links;
}
function ddgResultLinks(html) {
  const found = [];
  for (const match of String(html || "").matchAll(/<a[^>]+class=["'][^"']*result__a[^"']*["'][^>]+href=["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi)) {
    let href = decode(match[1]);
    try { const parsed = new URL(href, "https://html.duckduckgo.com"); const target = parsed.searchParams.get("uddg"); if (target) href = decodeURIComponent(target); } catch {}
    if (/^https?:/i.test(href)) found.push({ url: href, title: clean(decode(match[2].replace(/<[^>]+>/g, " ")), 150) });
  }
  return found.slice(0, 10);
}
async function webSearch(query, limit = 8) {
  const response = await request("https://html.duckduckgo.com/html/?q=" + encodeURIComponent(query), { headers: { "accept": "text/html" } }, 14000);
  return ddgResultLinks(await response.text()).slice(0, limit);
}
async function geocode(location, countryCode = "us") {
  const url = "https://nominatim.openstreetmap.org/search?format=jsonv2&limit=1&countrycodes=" + encodeURIComponent(countryCode) + "&q=" + encodeURIComponent(location);
  const results = await requestJson(url, { headers: { "accept": "application/json" } }, 12000);
  if (!Array.isArray(results) || !results.length) throw new Error("Could not locate '" + location + "' in the United States. Try a city, state, ZIP code or metro area.");
  return { lat: Number(results[0].lat), lon: Number(results[0].lon), label: results[0].display_name };
}
function osmAddress(tags) {
  const street = [tags["addr:housenumber"], tags["addr:street"]].filter(Boolean).join(" ");
  return [tags["addr:full"], street, tags["addr:city"], tags["addr:state"], tags["addr:postcode"], "USA"].filter(Boolean).join(", ");
}
function normalizeOsm(element) {
  const tags = element && element.tags && typeof element.tags === "object" ? element.tags : {};
  const center = element.center || element;
  const website = tags["contact:website"] || tags.website || tags.url || "";
  return {
    name: clean(tags.name, 160),
    category: ["craft", "office", "shop", "amenity", "healthcare", "industrial", "tourism", "leisure", "man_made"].map(k => tags[k] ? k + "=" + tags[k] : "").filter(Boolean).join(", "),
    address: clean(osmAddress(tags), 250),
    phone: clean(tags["contact:phone"] || tags.phone || tags.mobile, 80),
    email: clean(tags["contact:email"] || tags.email, 140).toLowerCase(),
    website: website && /^https?:/i.test(website) ? website : "",
    lat: Number(center.lat), lon: Number(center.lon),
    source: "OpenStreetMap",
    sourceUrl: "https://www.openstreetmap.org/" + element.type + "/" + element.id
  };
}
function relevant(record, query) {
  const words = clean(query, 120).toLowerCase().split(/[^a-z0-9]+/).filter(x => x.length > 2 && !["company", "companies", "business", "businesses", "near", "find", "the", "and"].includes(x));
  if (!words.length) return true;
  const haystack = (record.name + " " + record.category).toLowerCase();
  const synonyms = { roofing: ["roofer", "roof"], roofer: ["roofing"], contractor: ["contractors"], contractors: ["contractor"], hvac: ["heating", "air conditioning"], plumber: ["plumbing"], electrician: ["electrical"] };
  return words.some(word => [word, ...(synonyms[word] || [])].some(term => haystack.includes(term)));
}
async function overpassSearch(point, radius) {
  const r = Math.max(1000, Math.min(50000, Number(radius || 15) * 1000));
  const keys = ["shop", "office", "craft", "amenity", "healthcare", "industrial", "tourism", "leisure"];
  const selectors = ["node", "way", "relation"].flatMap(type => keys.map(key => type + "(around:" + r + "," + point.lat + "," + point.lon + ")[name][" + key + "];"));
  const query = "[out:json][timeout:25];(" + selectors.join("") + ");out center tags;";
  const endpoints = ["https://overpass-api.de/api/interpreter", "https://overpass.kumi.systems/api/interpreter"];
  let lastError;
  for (const endpoint of endpoints) {
    try {
      const response = await request(endpoint, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded;charset=UTF-8", "accept": "application/json" }, body: "data=" + encodeURIComponent(query) }, 30000);
      const data = await response.json();
      return Array.isArray(data.elements) ? data.elements : [];
    } catch (error) { lastError = error; }
  }
  throw new Error("Business map search is temporarily unavailable: " + String(lastError && lastError.message || lastError));
}
async function enrichWebsite(record) {
  if (!record.website) return record;
  const urls = [record.website];
  try {
    const response = await request(record.website, {}, 10000);
    const html = await response.text();
    const contacts = extractContacts(html);
    if (!record.email && contacts.emails.length) { record.email = contacts.emails[0]; record.emailSource = response.url || record.website; }
    if (!record.phone && contacts.phones.length) { record.phone = contacts.phones[0]; record.phoneSource = response.url || record.website; }
    urls.push(...htmlLinks(html, response.url || record.website).filter(link => /contact|about|location|support|get-in-touch/i.test(link.label + " " + link.href)).map(link => link.href).slice(0, 3));
  } catch (error) { record.enrichmentNote = "Website not readable: " + String(error.message || error); }
  for (const url of [...new Set(urls)].slice(0, 4)) {
    if (record.email && record.phone) break;
    try {
      const response = await request(url, {}, 8000);
      const contacts = extractContacts(await response.text());
      if (!record.email && contacts.emails.length) { record.email = contacts.emails[0]; record.emailSource = response.url || url; }
      if (!record.phone && contacts.phones.length) { record.phone = contacts.phones[0]; record.phoneSource = response.url || url; }
    } catch {}
  }
  return record;
}
async function googlePlacesSearch(query, location, limit, regionCode = "US") {
  const key = String(process.env.GOOGLE_MAPS_API_KEY || "").trim();
  if (!key) throw new Error("GOOGLE_MAPS_API_KEY is not configured on the Mills workers.");
  const fieldMask = [
    "places.id", "places.displayName", "places.formattedAddress",
    "places.nationalPhoneNumber", "places.internationalPhoneNumber",
    "places.websiteUri", "places.googleMapsUri", "places.types",
    "places.businessStatus"
  ].join(",");
  const response = await fetch("https://places.googleapis.com/v1/places:searchText", {
    method: "POST",
    headers: { "content-type": "application/json", "accept": "application/json", "x-goog-api-key": key, "x-goog-fieldmask": fieldMask },
    body: JSON.stringify({ textQuery: query + " in " + location, languageCode: "en", regionCode: regionCode, pageSize: Math.max(1, Math.min(20, limit)) }),
    signal: AbortSignal.timeout(20000)
  });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error("Google Places Text Search returned HTTP " + response.status + ": " + clean(payload.error && payload.error.message || response.statusText, 240));
  const places = Array.isArray(payload.places) ? payload.places : [];
  return places.map(place => ({
    name: clean(place.displayName && place.displayName.text, 160),
    category: Array.isArray(place.types) ? place.types.slice(0, 5).join(", ") : query,
    address: clean(place.formattedAddress, 250),
    phone: clean(place.nationalPhoneNumber || place.internationalPhoneNumber, 80),
    email: "",
    website: clean(place.websiteUri, 220),
    googleMapsUri: clean(place.googleMapsUri, 300),
    businessStatus: place.businessStatus,
    source: "Google Maps Places API",
    sourceUrl: clean(place.googleMapsUri, 300)
  }));
}
async function apolloPost(endpoint, body = {}, params = {}) {
  const key = String(process.env.APOLLO_API_KEY || "").trim();
  if (!key) throw new Error("APOLLO_API_KEY is not configured on the Mills workers.");
  const url = new URL("https://api.apollo.io/api/v1/" + endpoint);
  for (const [name, value] of Object.entries(params || {})) {
    if (Array.isArray(value)) for (const item of value) url.searchParams.append(name + "[]", String(item));
    else if (value !== undefined && value !== null) url.searchParams.set(name, String(value));
  }
  const response = await fetch(url.href, {
    method: "POST",
    headers: { "content-type": "application/json", "accept": "application/json", "cache-control": "no-cache", "x-api-key": key },
    body: JSON.stringify(body || {}),
    signal: AbortSignal.timeout(20000)
  });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error("Apollo " + endpoint + " returned HTTP " + response.status + ": " + clean(payload.error || payload.message || payload.error_description || response.statusText, 240));
  return payload;
}
async function apolloCompanyProspects(query, location, limit, country = "United States") {
  const normalizedQuery = query.toLowerCase();
  const keywordTags = [query];
  if (/roof|roofer/.test(normalizedQuery)) keywordTags.push("roofing", "roofer", "roof contractor", "roofing contractor");
  if (/plumb/.test(normalizedQuery)) keywordTags.push("plumbing", "plumber");
  if (/hvac|heating|air conditioning/.test(normalizedQuery)) keywordTags.push("hvac", "heating and air conditioning", "air conditioning contractor");
  if (/electric/.test(normalizedQuery)) keywordTags.push("electrical", "electrician");
  const companyData = await apolloPost("mixed_companies/search", {}, {
    q_organization_keyword_tags: [...new Set(keywordTags)],
    organization_locations: [location + ", " + country],
    per_page: Math.min(25, limit),
    page: 1
  });
  const companies = Array.isArray(companyData.organizations) ? companyData.organizations : [];
  const peopleByCompany = await Promise.all(companies.slice(0, limit).map(async company => {
    const id = company.id || company.organization_id;
    if (!id) return { company, person: null };
    try {
      const peopleData = await apolloPost("mixed_people/api_search", {}, {
        organization_ids: [id],
        person_seniorities: ["owner", "founder", "c_suite", "partner"],
        per_page: 1,
        page: 1
      });
      const people = Array.isArray(peopleData.people) ? peopleData.people : [];
      return { company, person: people[0] || null };
    } catch (error) { return { company, personError: String(error.message || error) }; }
  }));
  const candidates = peopleByCompany.filter(row => row.person && row.person.id);
  let enriched = [];
  if (candidates.length) {
    try {
      const data = await apolloPost("people/bulk_match", {
        details: candidates.slice(0, 10).map(row => ({ id: row.person.id }))
      }, { reveal_personal_emails: false, reveal_phone_number: false });
      enriched = Array.isArray(data.matches) ? data.matches : Array.isArray(data.people) ? data.people : [];
    } catch (error) {
      return { companies, peopleByCompany, enrichmentError: String(error.message || error) };
    }
  }
  const byId = new Map(enriched.map(person => [String(person.id || ""), person]));
  return {
    companies,
    peopleByCompany: peopleByCompany.map(row => ({
      company: row.company,
      person: row.person ? { ...row.person, ...(byId.get(String(row.person.id)) || {}) } : null,
      personError: row.personError
    })),
    creditNote: "Current Apollo plans: company search costs 1 credit per page; people search costs 0 credits. Bulk people enrichment costs 1 credit per person when demographic/email data is returned, plus 8 credits if a mobile phone is returned. Mobile-phone reveal is disabled. Legacy plans and waterfall configurations may differ; check Apollo Settings > Billing and credits > Credit usage."
  };
}
async function prospectSearch(userId, args = {}) {
  const query = clean(args.query || args.category || "businesses", 120);
  const location = clean(args.location, 160);
  const country = clean(args.country || "United States", 80);
  const countryCode = clean(args.country_code || (country.toLowerCase().includes("nigeria") ? "ng" : country.toLowerCase().includes("canada") ? "ca" : country.toLowerCase().includes("united kingdom") || country.toLowerCase() === "uk" ? "gb" : country.toLowerCase().includes("australia") ? "au" : "us"), 2).toLowerCase();
  if (!location) return "Please include a city, state, ZIP/postal code or metro area and country so I can search the correct map area.";
  const limit = Math.max(1, Math.min(20, Number(args.limit || 10)));
  const radius = Math.max(1, Math.min(50, Number(args.radius_km || 15)));
  let googleResult = null;
  if (args.use_google_maps === true) {
    if (!process.env.GOOGLE_MAPS_API_KEY) {
      googleResult = { note: "Google Maps Places API is not connected to Mills. Add the GOOGLE_MAPS_API_KEY repository secret to enable live Google Maps business results." };
    } else if (args.confirm_google_maps_billing !== true) {
      googleResult = { note: "Google Maps Places API is configured, but no request was made. Text Search is billable by the requested field-mask SKU. Ask the operator to approve Google Maps API usage before setting confirm_google_maps_billing=true." };
    } else {
      try { googleResult = { records: await googlePlacesSearch(query, location + ", " + country, limit, countryCode.toUpperCase()) }; }
      catch (error) { googleResult = { note: "Google Maps Places request failed; continuing with public map/web sources. " + String(error.message || error) }; }
    }
  }
  let apolloResult = null;
  if (args.use_apollo === true) {
    if (!process.env.APOLLO_API_KEY) {
      apolloResult = { note: "Apollo is not connected to Mills yet. Add the APOLLO_API_KEY repository secret to enable Apollo company and decision-maker search." };
    } else if (args.confirm_apollo_credits !== true) {
      apolloResult = { note: "Apollo is connected, but no Apollo calls were made. On current plans, company search costs 1 credit per page; people search costs 0 credits; bulk people enrichment costs 1 credit per person when demographic/email data is returned, plus 8 credits if a mobile phone is returned. Mobile-phone reveal is disabled; legacy plans and waterfall configurations may differ. Ask the operator to approve credit use before setting confirm_apollo_credits=true." };
    } else {
      try { apolloResult = await apolloCompanyProspects(query, location, limit, country); }
      catch (error) { apolloResult = { note: "Apollo request failed; continuing with public map and web sources. " + String(error.message || error) }; }
    }
  }
  let point = { label: location };
  let mapError = "";
  try { point = await geocode(location, countryCode); }
  catch (error) { mapError = "Map geocoding unavailable: " + String(error.message || error); }
  let elements = [];
  if (Number.isFinite(point.lat) && Number.isFinite(point.lon)) {
    try { elements = await overpassSearch(point, radius); }
    catch (error) { mapError = "Map data unavailable: " + String(error.message || error); }
  }
  const seen = new Set();
  let records = elements.map(normalizeOsm).filter(r => r.name && relevant(r, query));
  if (googleResult && Array.isArray(googleResult.records)) records = googleResult.records.concat(records);
  records = records.filter(r => r.name).filter(r => {
    const key = (r.name + "|" + r.address).toLowerCase();
    if (seen.has(key)) return false;
    seen.add(key); return true;
  });
  records = records.slice(0, Math.max(limit * 2, limit));
  const webResults = await webSearch(query + " " + location + " company website contact", Math.min(8, limit)).catch(() => []);
  for (const result of webResults) {
    const host = (() => { try { return new URL(result.url).hostname.replace(/^www\./, ""); } catch { return ""; } })();
    if (!host || /duckduckgo|google|bing|facebook|linkedin|yelp|yellowpages|bbb\.org/i.test(host)) continue;
    if (records.some(r => r.website && (() => { try { return new URL(r.website).hostname.replace(/^www\./, "") === host; } catch { return false; } })())) continue;
    const title = clean(result.title.replace(/\s+[|–-].*$/, ""), 120);
    if (!title) continue;
    records.push({ name: title, category: query, address: "", phone: "", email: "", website: result.url, source: "Web search result", sourceUrl: result.url });
    if (records.length >= limit * 2) break;
  }
  records = await Promise.all(records.slice(0, limit).map(enrichWebsite));
  const date = new Date().toISOString().slice(0, 10);
  const rows = records.map((r, i) => {
    const maps = r.googleMapsUri || ("https://www.google.com/maps/search/?api=1&query=" + encodeURIComponent([r.name, r.address || location].filter(Boolean).join(" ")));
    return [(i + 1) + ". " + r.name, "Category: " + (r.category || query), "Address: " + (r.address || "Not found in public map data"), "Phone: " + (r.phone || "Not publicly found"), "Email: " + (r.email || "Not publicly found"), "Website: " + (r.website || "Not found"), "Business status: " + (r.businessStatus || "Not available"), "Google Maps: " + maps, "Source: " + (r.sourceUrl || r.source) + (r.emailSource ? " | Email checked: " + r.emailSource : "") + (r.phoneSource ? " | Phone checked: " + r.phoneSource : "")].join("\n");
  });
  const apolloRows = apolloResult && Array.isArray(apolloResult.peopleByCompany) ? apolloResult.peopleByCompany.map((row, i) => {
    const company = row.company || {};
    const person = row.person || {};
    const phone = company.primary_phone && (company.primary_phone.sanitized_number || company.primary_phone.number) || company.phone || "Not available";
    return "APOLLO " + (i + 1) + ". " + clean(company.name, 140) + "\nCompany phone: " + clean(phone, 80) + "\nWebsite: " + clean(company.website_url || company.primary_domain, 180) + "\nDecision-maker: " + clean(person.name || [person.first_name, person.last_name].filter(Boolean).join(" "), 120) + "\nTitle: " + clean(person.title, 100) + "\nWork email: " + clean(person.email, 140) + "\nEmail status: " + clean(person.email_status || "not returned", 40) + "\nLinkedIn: " + clean(person.linkedin_url, 180);
  }) : [];
  const apolloText = apolloRows.length ? "\n\nAPOLLO COMPANY + CONTACT RESULTS\n" + apolloRows.join("\n\n") + "\n" + clean(apolloResult.creditNote, 500) : apolloResult && apolloResult.note ? "\n\nAPOLLO STATUS: " + apolloResult.note : "";
  const googleText = googleResult && googleResult.note ? "\n\nGOOGLE MAPS STATUS: " + googleResult.note : googleResult && Array.isArray(googleResult.records) ? "\n\nGOOGLE MAPS PLACES RESULTS: " + googleResult.records.length + " live Google Maps results included." : "";
  return "BUSINESS PROSPECT SEARCH\nQuery: " + query + "\nCountry: " + country + "\nArea: " + point.label + "\nRadius: " + radius + " km\nChecked: " + date + "\nMap sources: OpenStreetMap and public web search; optional Google Maps Places API results when configured and approved.\nPublic map/web results: " + records.length + "\n\n" + (rows.join("\n\n") || "No matching businesses were found in the available public map/web sources. Try a wider radius or a nearby city.") + googleText + apolloText + "\n\nData quality: Google Maps Places, public map, web and optional Apollo data. Missing email/phone fields were not guessed. Verify the business is active and confirm details before outreach.";
}
function workspacePath(userId) {
  const base = path.resolve(config.userWorkspace(userId));
  const dir = path.join(base, "downloads", "apps");
  fs.mkdirSync(dir, { recursive: true });
  return { base, dir };
}
async function appSearch(userId, args = {}, options = {}) {
  const query = clean(args.query || args.app || "", 120);
  if (!query) return "Tell me the app name and whether you want Android or Windows.";
  const platform = String(args.platform || "both").toLowerCase();
  const lines = ["APP DISCOVERY: " + query];
  if (platform === "windows" || platform === "both") {
    try {
      const deviceTools = require("./device_tools");
      const result = await deviceTools.device(userId, { target: "windows", action: "search_apps", query }, options);
      lines.push("Windows package search:\n" + String(result).slice(0, 5000));
    } catch (error) { lines.push("Windows package search unavailable: " + String(error.message || error)); }
    lines.push("Microsoft Store search: https://apps.microsoft.com/search?query=" + encodeURIComponent(query));
  }
  if (platform === "android" || platform === "both") lines.push("Google Play search: https://play.google.com/store/search?q=" + encodeURIComponent(query) + "&c=apps");
  if (platform === "ios" || platform === "both") lines.push("Apple App Store search: https://apps.apple.com/us/search?term=" + encodeURIComponent(query));
  const results = await webSearch(query + " official app download " + (platform === "android" ? "Android APK" : platform === "windows" ? "Windows installer" : ""), 6).catch(() => []);
  lines.push("Publisher/download pages:");
  lines.push(...results.map((r, i) => (i + 1) + ". " + r.title + " — " + r.url));
  lines.push("Choose the official publisher or app-store listing. Do not install repackaged APKs or installers from unknown mirrors.");
  return lines.join("\n");
}
async function appDownload(userId, args = {}, options = {}) {
  const raw = String(args.url || "").trim();
  let url;
  try { url = new URL(raw); } catch { return "error: provide the exact HTTPS download URL from the app publisher or official store."; }
  if (url.protocol !== "https:" || url.username || url.password) return "error: app downloads require a credential-free HTTPS publisher URL.";
  const publisherDomain = clean(args.publisher_domain, 180).toLowerCase().replace(/^www\./, "");
  const downloadHost = url.hostname.toLowerCase().replace(/^www\./, "");
  if (!publisherDomain || !(downloadHost === publisherDomain || downloadHost.endsWith("." + publisherDomain))) return "error: provide publisher_domain and use a direct download hosted on that publisher's domain. Do not use third-party APK or installer mirrors.";
  const platform = String(args.platform || "android").toLowerCase();
  const extension = path.extname(url.pathname).toLowerCase();
  if (platform === "android" && extension !== ".apk") return "error: Android downloads must be direct .apk files. A Play Store page is not an APK download.";
  if (platform === "windows" && ![".exe", ".msi", ".msix", ".appx"].includes(extension)) return "error: Windows downloads must be .exe, .msi, .msix or .appx files.";
  if (!["android", "windows"].includes(platform)) return "error: platform must be android or windows.";
  const deviceTools = require("./device_tools");
  const filename = clean(args.filename || path.basename(url.pathname) || ("app-" + Date.now() + extension), 100).replace(/[^a-zA-Z0-9_.-]/g, "_");
  return deviceTools.device(userId, { target: platform, action: "download", url: url.href, filename, publisher_domain: publisherDomain }, options);
}
async function appInstall(userId, args = {}, options = {}) {
  const platform = String(args.platform || "android").toLowerCase();
  const deviceTools = require("./device_tools");
  if (platform === "windows") {
    if (args.file) return deviceTools.device(userId, { target: "windows", action: "install_file", file: args.file }, options);
    const packageId = clean(args.package_id || args.package || "", 140);
    if (!packageId) return "error: provide the exact Winget package ID from the search result.";
    return deviceTools.device(userId, { target: "windows", action: "install", package: packageId }, options);
  }
  if (platform === "android") {
    const relative = String(args.file || "").replace(/\\/g, "/").trim();
    if (!/^downloads\/apps\/[a-zA-Z0-9_.-]+\.apk$/i.test(relative)) return "error: provide the device-local APK path returned by app_finder download (downloads/apps/<file>.apk).";
    // The file is stored on the Android worker, not on the controller disk.
    // Let that same worker validate existence and the APK signature during install.
    return deviceTools.device(userId, { target: "android", action: "install", file: relative }, options);
  }
  return "error: platform must be android or windows.";
}
async function apps(userId, args = {}, options = {}) {
  const action = String(args.action || "search").toLowerCase();
  if (action === "search") return appSearch(userId, args, options);
  if (action === "download") return appDownload(userId, args, options);
  if (action === "install") return appInstall(userId, args, options);
  return "Unsupported app_finder action. Use search, download or install.";
}
async function prospect(userId, args = {}) {
  if (String(args.action || "search").toLowerCase() !== "search") return "Unsupported prospect action. Use search.";
  return prospectSearch(userId, args);
}
module.exports = { prospect, apps, appSearch, appDownload, appInstall, prospectSearch, extractContacts };
