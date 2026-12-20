"use strict";
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

(async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "mills-everyday-tools-"));
  process.env.VEX_DATA_DIR = dataDir;
  process.env.ADMIN_ID = "everyday-tools-smoke";
  const tools = require("../src/everyday_tools");
  const originalFetch = global.fetch;
  let lastGeocodeCountry = "";
  let googlePlacesCalls = 0;
  let apolloCalls = 0;
  global.fetch = async (input) => {
    const url = String(input);
    const make = (payload, type = "json", finalUrl = url) => ({
      ok: true, status: 200, url: finalUrl,
      headers: { get: () => "512" },
      json: async () => payload,
      text: async () => String(payload),
      arrayBuffer: async () => Buffer.from(payload)
    });
    if (url.includes("places.googleapis.com")) {
      googlePlacesCalls += 1;
      return make({ places: [{
        id: "maps-place-1",
        displayName: { text: "Maps Roofing Pros" },
        formattedAddress: "100 Main St, Dallas, TX 75001, USA",
        nationalPhoneNumber: "(214) 555-0144",
        websiteUri: "",
        googleMapsUri: "https://maps.google.com/?cid=maps-place-1",
        types: ["roofing_contractor"],
        businessStatus: "OPERATIONAL",
        rating: 4.8,
        userRatingCount: 52
      }] });
    }
    if (url.includes("api.apollo.io")) {
      apolloCalls += 1;
      return make({ organizations: [], people: [], matches: [] });
    }
    if (url.includes("nominatim.openstreetmap.org")) {
      lastGeocodeCountry = new URL(url).searchParams.get("countrycodes") || "";
      return make([{ lat: "32.7767", lon: "-96.7970", display_name: "Dallas, Texas, United States" }]);
    }
    if (url.includes("overpass-api.de") || url.includes("overpass.kumi.systems")) {
      return make({ elements: [{
        type: "node", id: 123, lat: 32.77, lon: -96.79,
        tags: {
          name: "Acme Roofing LLC", craft: "roofer", phone: "+1 214 555 0199",
          website: "https://acme.example", "addr:city": "Dallas", "addr:state": "TX"
        }
      }] });
    }
    if (url.includes("html.duckduckgo.com")) return make("<html></html>", "text");
    if (url.startsWith("https://acme.example")) {
      return make('<html><body>Contact us <a href="mailto:hello@acme.example">Email</a><a href="tel:+12145550199">Call</a></body></html>', "text");
    }
    throw new Error("Unexpected URL in smoke test: " + url);
  };
  try {
    const deviceSource = fs.readFileSync(path.join(__dirname, "..", "src", "device_tools.js"), "utf8");
    assert.match(deviceSource, /ANDROID_APP_DOWNLOAD_VERIFIED/, "Android worker must verify downloaded APKs");
    assert.match(deviceSource, /WINDOWS_APP_DOWNLOAD_VERIFIED/, "Windows worker must verify downloaded installers");
    assert.match(deviceSource, /search_apps/, "Windows worker must expose Winget package search");
    assert.match(deviceSource, /install_file/, "Windows worker must support verified installer execution");
    const toolsSource = fs.readFileSync(path.join(__dirname, "..", "src", "tools.js"), "utf8");
    assert.match(toolsSource, /app_finder/, "app_finder must be registered in the runtime tool handler");
    assert.match(toolsSource, /prospect/, "prospect must be registered in the runtime tool handler");
    const contacts = tools.extractContacts("Contact hello@samplebusiness.com or call +1 (214) 555-0100");
    assert.ok(contacts.emails.includes("hello@samplebusiness.com"), "email extraction must return public email text");
    assert.ok(contacts.phones.length, "phone extraction must find a public phone number");
    const nigerianContacts = tools.extractContacts("Call +234 803 123 4567");
    assert.ok(nigerianContacts.phones.some(phone => phone.replace(/\D/g, "").startsWith("234")), "phone extraction must support Nigerian international numbers");

    const result = await tools.prospectSearch("everyday-tools-smoke", {
      action: "search", query: "roofing contractors", location: "Dallas, TX", radius_km: 15, limit: 5
    });
    assert.match(result, /Acme Roofing LLC/, "prospect search must return map business names");
    assert.match(result, /hello@acme\.example/, "prospect search must enrich public company email from its website");
    assert.match(result, /Google Maps:/, "prospect search must include a Google Maps search link");
    assert.match(result, /OpenStreetMap/, "prospect search must disclose its map data source");
    process.env.GOOGLE_MAPS_API_KEY = "test-google-maps-key";
    const googleNoConsent = await tools.prospectSearch("everyday-tools-smoke", {
      action: "search", query: "roofing contractors", location: "Dallas, TX", radius_km: 15, limit: 5, use_google_maps: true
    });
    assert.match(googleNoConsent, /no request was made/i, "Google Places must not be called without explicit billing approval");
    assert.equal(googlePlacesCalls, 0, "Google Places API must remain idle until approved");
    const googleResult = await tools.prospectSearch("everyday-tools-smoke", {
      action: "search", query: "roofing contractors", location: "Dallas, TX", radius_km: 15, limit: 5,
      use_google_maps: true, confirm_google_maps_billing: true
    });
    assert.match(googleResult, /Maps Roofing Pros/, "Google Places API results must be included when configured and approved");
    assert.match(googleResult, /maps\.google\.com/, "Google Places Maps URI must be preserved");
    assert.match(googleResult, /GOOGLE MAPS PLACES RESULTS/, "Google Maps source must be identified");
    assert.equal(googlePlacesCalls, 1, "approved Google Places search must make exactly one API request");
    process.env.APOLLO_API_KEY = "test-apollo-key";
    const apolloNoConsent = await tools.prospectSearch("everyday-tools-smoke", {
      action: "search", query: "roofing contractors", location: "Dallas, TX", radius_km: 15, limit: 5, use_apollo: true
    });
    assert.match(apolloNoConsent, /no Apollo request was made/i, "Apollo credits must not be consumed without explicit approval");
    assert.equal(apolloCalls, 0, "Apollo API must remain idle until approved");

    await tools.prospectSearch("everyday-tools-smoke", { action: "search", query: "roofing contractors", location: "Lagos", country: "Nigeria", limit: 3 });
    assert.equal(lastGeocodeCountry, "ng", "prospecting must geocode Nigeria with the correct country code");


    const appSearch = await tools.apps("everyday-tools-smoke", { action: "search", query: "WhatsApp", platform: "android" });
    assert.match(appSearch, /play\.google\.com\/store\/search/, "Android app discovery must provide the Play Store search");
    assert.match(await tools.apps("everyday-tools-smoke", { action: "download", platform: "android", url: "http://bad.example/app.apk" }), /HTTPS/, "app downloads must reject insecure HTTP");
    assert.match(await tools.apps("everyday-tools-smoke", { action: "download", platform: "android", url: "https://mirror.example/app.apk", publisher_domain: "official.example" }), /publisher_domain/, "app downloads must reject third-party mirrors");

    assert.match(await tools.apps("everyday-tools-smoke", { action: "install", platform: "windows" }), /Winget package ID/, "Windows install must require an exact package ID");
    console.log("EVERYDAY_TOOLS_SMOKE_PASS: US map prospecting, public contact enrichment, source links, app discovery and download/install validation.");
  } finally {
    global.fetch = originalFetch;
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
})().catch(error => {
  console.error("EVERYDAY_TOOLS_SMOKE_FAIL:", error.stack || error.message);
  process.exitCode = 1;
});
