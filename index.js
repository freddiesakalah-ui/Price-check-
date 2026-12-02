// =========================================================================
// 1. ALL IMPORTS (Using CommonJS require)
// =========================================================================
const express = require('express');
const Airtable = require('airtable');
const { Resend } = require('resend');
const resend = new Resend(process.env.RESEND_API_KEY);
const multer = require('multer');
const FormData = require('form-data');
const crypto = require('crypto');
const cors = require('cors');
const jwt = require('jsonwebtoken');



// 1. Initialize Express App ONCE
const app = express();
app.use(cors({
    origin: [
        'https://freddiesakalah-ui.github.io',
        'http://localhost:3000'
    ],
    methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
    allowedHeaders: ['Content-Type', 'Authorization', 'x-admin-key']
}));
app.use(express.json({ limit: '10mb' }));

// Added 271126 0123am:::::::::::::::::::::::
// =========================================================================
// SHOP MANAGER AUTH & CATALOG ROUTES
// =========================================================================

// 0. GET /api/shops - Public shop list for login dropdown/datalist (no PINs!)
app.get('/api/shops', async (req, res) => {
    try {
        const records = await base('Shops')
            .select({
                fields: ['Shop Name', 'Status'],
                maxRecords: 200
            })
            .all();

        const shops = records
            .filter(r => (r.get('Status') || 'Active') !== 'Inactive')
            .map(r => ({
                id: r.id,
                shopName: r.get('Shop Name') || r.id,
                status: r.get('Status') || 'Active'
            }));

        return res.json({ success: true, shops });
    } catch (err) {
        console.error('Error loading shops:', err);
        return res.status(500).json({ success: false, message: 'Failed to load shops.' });
    }
});

// 1. POST /api/shop/login - Existing shop login route goes right below this



//added 271126:::::::::::::::::::::::::
const SHOP_JWT_SECRET = process.env.SHOP_JWT_SECRET || 'change-this-shop-secret-in-render';
const MAX_FAILED_ATTEMPTS = 5;

function verifyShopManager(req, res, next) {
    const authHeader = req.headers['authorization'];
    const token = authHeader && authHeader.split(' ')[1];
    if (!token) {
        return res.status(401).json({ success: false, message: 'Missing shop session token.' });
    }
    try {
        const decoded = jwt.verify(token, SHOP_JWT_SECRET);
        req.shopId = decoded.shopId;
        req.shopName = decoded.shopName;
        next();
    } catch (err) {
        return res.status(403).json({ success: false, message: 'Session expired or invalid. Please log in again.' });
    }
}
//added  27112026:::::
app.post('/api/shop/login', async (req, res) => {
    try {
        const { shopId, pin } = req.body;
        if (!shopId || !pin) {
            return res.status(400).json({ success: false, message: 'Shop and PIN are required.' });
        }

        const cleanId = String(shopId).trim();
        let shop = null;

        if (cleanId.startsWith('rec')) {
            try {
                shop = await base('Shops').find(cleanId);
            } catch (e) {
                if (e.statusCode !== 404) throw e;
            }
        } else {
            const numericId = Number(cleanId);
            const formula = Number.isInteger(numericId)
                ? `{Shop ID} = ${numericId}`
                : `{Shop ID} = '${cleanId.replace(/'/g, "\\'")}'`;

            const matches = await base('Shops')
                .select({
                    filterByFormula: formula,
                    maxRecords: 1
                })
                .firstPage();
            shop = matches[0] || null;
        }

        if (!shop) {
            return res.status(404).json({
                success: false,
                message: 'Shop not found. Check the Shop ID or Record ID.'
            });
        }

        const isActive = shop.get('Active');
        if (isActive === false) {
            return res.status(403).json({
                success: false,
                message: 'This shop is inactive. Contact Admin.'
            });
        }

        const status = shop.get('Status') || 'Active';
        const failedAttempts = Number(shop.get('Failed Attempts') || 0);

        if (status === 'Locked') {
            return res.status(423).json({
                success: false,
                message: 'Shop account is locked due to failed PIN attempts. Contact Admin to unlock.'
            });
        }

        const storedPin = String(shop.get('Security PIN') ?? shop.get('PIN') ?? '').trim();
        if (String(pin).trim() !== storedPin) {
            const nextAttempts = failedAttempts + 1;
            const shouldLock = nextAttempts >= MAX_FAILED_ATTEMPTS;

            await base('Shops').update(shop.id, {
                'Failed Attempts': nextAttempts,
                ...(shouldLock ? { 'Status': 'Locked' } : {})
            });

            return res.status(401).json({
                success: false,
                message: shouldLock
                    ? 'Account locked after too many failed attempts. Contact Admin.'
                    :`Invalid PIN. ${MAX_FAILED_ATTEMPTS - nextAttempts} attempt(s) remaining.`
        });
    }

    if (failedAttempts > 0) {
        await base('Shops').update(shop.id, { 'Failed Attempts': 0 });
    }

    const shopName = shop.get('Shop Name') || shop.id;
    const token = jwt.sign({ shopId: shop.id, shopName }, SHOP_JWT_SECRET, { expiresIn: '8h' });

    return res.json({ success: true, token, shopName });
} catch (err) {
    console.error('Shop login error:', err);
    return res.status(500).json({ success: false, message: 'Server error during login.' });
}
});

function normPart(val, fallback = 'none') {
    const cleaned = String(val ?? '')
        .trim()
        .toLowerCase()
        .replace(/\s+/g, ' ');
    return cleaned || fallback;
}

function buildCompositePriceKey({
    shopId,
    locationId,
    subLocation,
    productId,
    flavour,
    unit,
   // Disable the field "size 271126 13:00 " size,
    brand,
    city
}) {
    return [
        `shop:${normPart(shopId, '')}`,
        `loc:${normPart(locationId, '')}`,
        `sub:${normPart(subLocation)}`,
        `prod:${normPart(productId, '')}`,
        `flav:${normPart(flavour)}`,
        `unit:${normPart(unit)}`,
       // Disable the field "size 271126 13:00 " `size:${normPart(size)}`,
        `brand:${normPart(brand)}`,
        `city:${normPart(city)}`
    ].join('|');
}

async function resolveBrandRecord(brandName) {
    const trimmed = String(brandName || '').trim();
    if (!trimmed) return { id: null, name: '' };

    const escaped = trimmed.replace(/'/g, "\\'");
    const existing = await base('Brands')
        .select({
            filterByFormula: `LOWER({Brand Name}) = '${escaped.toLowerCase()}'`,
            maxRecords: 1
        })
        .firstPage();

    if (existing.length > 0) {
        return { id: existing[0].id, name: existing[0].get('Brand Name') || trimmed };
    }

    const created = await base('Brands').create({ 'Brand Name': trimmed });
    return { id: created.id, name: trimmed };
}

async function resolveLocationContext(locationId, fallbackCity, fallbackSubLocation) {
    let city = String(fallbackCity || '').trim();
    let subLocation = String(fallbackSubLocation || '').trim();

    if (locationId) {
        const locRec = await base('Locations').find(locationId);
        city = city || String(locRec.get('city') || '').trim();
        subLocation = subLocation || String(locRec.get('sub_location') || '').trim();
    }

    return { locationId: locationId || null, city, subLocation };
}

async function resolveOrCreateProductRecord({
    productId,
    productName,
    category,
    brandInfo,
 // Disable the field "size 271126 13:00 "   size,
    flavour
}) {
    if (productId) {
        const existingRec = await base('Products').find(productId);
        return {
            id: existingRec.id,
            name: existingRec.get('Product') || productName || '',
           // Disable the field "size 271126 13:00 " size: size || existingRec.get('Size') || '',
            flavour: flavour || existingRec.get('Flavour') || '',
            brandName: brandInfo.name || ''
        };
    }

    const cleanName = String(productName || '').trim();
    if (!cleanName) {
        throw new Error('Product name or existing product selection is required.');
    }

  // Disable the field "size 271126 13:00 "  const cleanSize = String(size || '').trim();
    const cleanFlavour = String(flavour || '').trim();
    const escapedName = cleanName.replace(/'/g, "\\'");

    const matches = await base('Products')
        .select({
            filterByFormula: `AND(LOWER({Product}) = '${escapedName.toLowerCase()}', LOWER(TRIM({Flavour} & '')) = '${cleanFlavour.toLowerCase()}')`, // Disable the field "size 271126 13:00 "
            maxRecords: 1
        })
        .firstPage();
if (matches.length > 0) {
        const rec = matches[0];
        return {
            id: rec.id,
            name: rec.get('Product') || cleanName,
            // Disable the field "size 271126 13:00 " size: cleanSize || rec.get('Size') || '',
            flavour: cleanFlavour || rec.get('Flavour') || '',
            brandName: brandInfo.name || ''
        };
    }

    const flavourArray = cleanFlavour
        ? cleanFlavour
            .split(',')
            .map((item) => item.trim())
            .filter(Boolean)
        : [];

    const fields = {
        'Product': cleanName,
        'Category': String(category || 'General').trim(),
        // Disable the field "size 271126 13:00 " 'Size': cleanSize,
        ...(flavourArray.length > 0 ? { 'Flavour': flavourArray } : {}),
        'Active': true
    };
    if (brandInfo.id) {
        fields['Brand (Link)'] = [brandInfo.id];
    }

    const created = await base('Products').create(fields, { typecast: true });

    return {
        id: created.id,
        name: cleanName,
        // Disable the field "size 271126 13:00 " size: cleanSize,
        flavour: cleanFlavour,
        brandName: brandInfo.name || ''
    };
}

async function logPriceHistory({
    shopId,
    productId,
    locationId,
    previousPrice,
    newPrice,
    currency,
    source,
    changedAt
}) {
    const fields = {
        'Shop': [shopId],
        'Product': [productId],
        'Previous Price': previousPrice,
        'New Price': newPrice,
        'Currency': currency || 'USD',
        'Source': source || 'Single Form',
        'Changed At': changedAt
    };
    if (locationId) {
        fields['Location'] = [locationId];
    }
    await base('Price_History').create(fields);
}
async function upsertShopPriceRecord({
    shopId,
    locationId,
    subLocation,
    productId,
    productName,
    category,
    brand,
    flavour,
    unit,
    city,
    priceUsd,
    currency = 'USD',
    availability = 'In Stock',
    source = 'Single Form'
}) {
    const numericPrice = Number(priceUsd);
    if (!Number.isFinite(numericPrice) || numericPrice <= 0) {
        throw new Error('Price USD must be a valid number greater than 0.');
    }

    const brandInfo = await resolveBrandRecord(brand);
    const locCtx = await resolveLocationContext(locationId, city, subLocation);
    const prodInfo = await resolveOrCreateProductRecord({
        productId,
        productName,
        category,
        brandInfo,
       // Disable the field "size 271126 13:00 " size,
        flavour
    });

    const compositeKey = buildCompositePriceKey({
        shopId,
        locationId: locCtx.locationId,
        subLocation: locCtx.subLocation,
        productId: prodInfo.id,
        flavour: prodInfo.flavour,
        unit,
       // Disable the field "size 271126 13:00 " size: prodInfo.size,
        brand: prodInfo.brandName,
        city: locCtx.city
    });

    const escapedKey = compositeKey.replace(/'/g, "\\'");
    const existingPrices = await base('Prices')
        .select({
            filterByFormula: `{Price Key} = '${escapedKey}'`,
            maxRecords: 1
        })
        .firstPage();

    const nowIso = new Date().toISOString();
    const todayDate = nowIso.slice(0, 10);
// --- PUT unitArray RIGHT HERE (before const commonFields = {) ---
    const unitArray = Array.isArray(unit)
        ? unit.map((item) => String(item || '').trim()).filter(Boolean)
        : unit
            ? String(unit)
                .split(',')
                .map((item) => item.trim())
                .filter(Boolean)
            : [];
    const commonFields = {
        'Shop': [shopId],
        'Product': [prodInfo.id],
        'Price USD': numericPrice,
        'Availability': availability,
       // 'Outdated Flag': false, // Omit false on checkbox or verify field type in Prices
       //  'city': locCtx.city,// Deactivate 'city': locCtx.city 011226 :11:34AM
        ...(unitArray.length > 0 ? { 'Unit': unitArray } : {}),
        // Do NOT set 'Flavour' directly—it is a Lookup field in Airtable 'Flavour': prodInfo.flavour, 281126 10:34AM
        // Do NOT set 'Brand' directly—it is a Lookup field in Airtable
        'Status': 'Active',
       // Do NOT set 'Last Modified': nowIso,  011226 12:20PM
        'Price Key': compositeKey,
        'Price Data': JSON.stringify({
            priceUsd: numericPrice,
            currency,
            unit: String(unit || '').trim(),
           // Disable the field "size 271126 13:00 " size: prodInfo.size,
            flavour: prodInfo.flavour,
            brand: prodInfo.brandName,
            city: locCtx.city,
            subLocation: locCtx.subLocation,
            updatedAt: nowIso
        })
    };

    if (locCtx.locationId) {
        commonFields['Location'] = [locCtx.locationId];
    }

    let previousPrice = null;
    let priceRecordId = null;

    if (existingPrices.length > 0) {
        const currentRec = existingPrices[0];
        priceRecordId = currentRec.id;
        previousPrice = Number(currentRec.get('Price USD') ?? 0);

        await base('Prices').update(priceRecordId, commonFields, { typecast: true });
    } else {
        const createdPrice = await base('Prices').create({
  ...commonFields,
  'Submission Date': todayDate
}, { typecast: true });
        priceRecordId = createdPrice.id;
    }

    if (previousPrice === null || previousPrice !== numericPrice) {
        await logPriceHistory({
            shopId,
            productId: prodInfo.id,
            locationId: locCtx.locationId,
            previousPrice,
            newPrice: numericPrice,
            currency,
            source,
            changedAt: nowIso
        });
    }

    return {
        priceRecordId,
        productId: prodInfo.id,
        compositeKey,
        previousPrice,
        newPrice: numericPrice
    };
}

// Authenticated shop manager endpoint
app.post('/api/shop/prices', verifyShopManager, async (req, res) => {
    try {
        const result = await upsertShopPriceRecord({
            shopId: req.shopId,
            ...req.body,
            source: 'Single Form'
        });

        return res.json({
            success: true,
            message: 'Shop price saved successfully.',
            data: result
        });
    } catch (err) {
        console.error('Error in POST /api/shop/prices:', err);
        return res.status(400).json({
            success: false,
            message: err.message || 'Failed to save shop price.'
        });
    }
});

app.get('/api/shop/products', verifyShopManager, async (req, res) => {
    try {
        const q = String(req.query.q || req.query.search || '').trim().toLowerCase();
        const records = await base('Products')
            .select({
                maxRecords: 200
            })
            .all();

        const products = records
            .filter((r) => r.get('Active') !== false)
            .map((r) => ({
                id: r.id,
                name: r.get('Product') || '',
                category: r.get('Category') || '',
                flavour: r.get('Flavour') || '',
                brand: r.get('Brand') || ''
            }))
            .filter((p) => !q || p.name.toLowerCase().includes(q));

        return res.json({ success: true, products });
    } catch (err) {
        console.error('Error loading shop products:', err);
        return res.status(500).json({ success: false, message: 'Failed to load products.' });
    }
});

app.get('/api/shop/products', verifyShopManager, async (req, res) => {
    try {
        const [productRecords, locationRecords, brandRecords] = await Promise.all([
            base('Products').select({ maxRecords: 200 }).all(),
            base('Locations').select({ maxRecords: 200 }).all(),
            base('Brands').select({ maxRecords: 200 }).all().catch(() => [])
        ]);

        const brandMap = new Map(
            brandRecords.map((b) => [b.id, b.get('Brand Name') || ''])
        );

        const products = productRecords
            .filter((r) => r.get('Active') !== false)
            .map((r) => {
                const rawBrand = r.get('Brand (Link)') || r.get('Brand') || '';
                const brandVal = Array.isArray(rawBrand)
                    ? (brandMap.get(rawBrand[0]) || rawBrand[0] || '')
                    : String(rawBrand || '');

                const rawFlavour = r.get('Flavour');
                const flavourVal = Array.isArray(rawFlavour)
                    ? rawFlavour.join(', ')
                    : String(rawFlavour || '');

                return {
                    id: r.id,
                    productName: r.get('Product') || '',
                    brand: brandVal,
                    size: r.get('Size') || '',
                    flavour: flavourVal
                };
            });

        const locations = locationRecords.map((r) => ({
            id: r.id,
            city: r.get('city') || r.get('City') || '',
            subLocation: r.get('sub_location') || r.get('Sub Location') || ''
        }));

        return res.json({ success: true, products, locations });
    } catch (err) {
        console.error('Error in GET /api/shop/products:', err);
        return res.status(500).json({ success: false, message: 'Failed to load catalog and locations.' });
    }
});
// =========================================================================
// 2. EXPRESS & MIDDLEWARE INITIALIZATION
// =========================================================================
// const app = express();
app.use(express.json({ limit: '10mb' }));

// Memory storage setup for Mailgun CSV attachments
const upload = multer({ limits: { fileSize: 10 * 1024 * 1024 } });

// Environment Variables
const PORT = process.env.PORT || 3000;
const MAILGUN_API_KEY = process.env.MAILGUN_API_KEY;
const MAILGUN_DOMAIN = process.env.MAILGUN_DOMAIN;
const airtable = new Airtable({ apiKey: process.env.AIRTABLE_API_KEY });
const base = airtable.base(process.env.AIRTABLE_BASE_ID);
const AIRTABLE_TOKEN = process.env.AIRTABLE_ACCESS_TOKEN;
const BASE_ID = process.env.AIRTABLE_BASE_ID; // Base ID: appwQZHTlwlpuDBUa
const ADMIN_API_KEY = process.env.ADMIN_API_KEY;

// 1. Define the verifyAdminKey middleware
const verifyAdminKey = (req, res, next) => {
    const adminKey = req.headers['x-admin-key'];
    
    // Replace 'L3tm3innow' with your environment variable process.env.ADMIN_SECRET_KEY if configured
    const masterKey = process.env.ADMIN_SECRET_KEY || process.env.ADMIN_SECRET_KEY; 

    if (adminKey && adminKey === masterKey) {
        next(); // Key matches! Proceed to the route handler.
    } else {
        res.status(401).json({ success: false, message: 'Unauthorized: Invalid or missing Master Admin Key' });
    }
};
// =========================================================================
// 3. YOUR EXISTING WORKING DIALOGFLOW CODE (FROM SCREENSHOT 1)
// =========================================================================
app.post('/', async (req, res) => {
  // -----------------------------------------------------------------------
  // KEEP ALL YOUR WORKING DIALOGFLOW FULFILLMENT LOGIC HERE EXACTLY AS IT IS
  // -----------------------------------------------------------------------
const express = require('express');
const Airtable = require('airtable');

const app = express();
app.use(express.json());

// Initialize Airtable using environment variables
const base = new Airtable({ apiKey: process.env.AIRTABLE_ACCESS_TOKEN }).base(process.env.AIRTABLE_BASE_ID);

// Google Maps API Key for Geocoding
const GOOGLE_MAPS_API_KEY = process.env.GOOGLE_MAPS_API_KEY || 'YOUR_GOOGLE_MAPS_API_KEY_HERE';

// Health check endpoint
app.get('/', (req, res) => {
    res.send('Webhook server is running! 🚀');
});

// Main Dialogflow CX Webhook Route
app.post('/webhook', async (req, res) => {
    const body = req.body;
    const tag = body.fulfillmentInfo?.tag;
    const sessionParameters = body.sessionInfo?.parameters || {};

    // =========================================================================
    // FEATURE 1: Google Maps Reverse Geocoding (tag: "reverseGeocode")
    // =========================================================================
    if (tag === 'reverseGeocode') {
        const lat = sessionParameters.lat;
        const lng = sessionParameters.lng;

        if (!lat || !lng) {
            return res.status(200).json({
                sessionInfo: { parameters: { ...sessionParameters } }
            });
        }

        try {
            const geocodeUrl = `https://maps.googleapis.com/maps/api/geocode/json?latlng=${lat},${lng}&key=${GOOGLE_MAPS_API_KEY}`;
            const apiRes = await fetch(geocodeUrl);
            const apiData = await apiRes.json();
            const results = apiData.results;

            let city = '';
            let subLocation = '';

            if (results && results.length > 0) {
                for (const component of results[0].address_components) {
                    if (component.types.includes('sublocality') || component.types.includes('neighborhood')) {
                        subLocation = component.long_name;
                    }
                    if (component.types.includes('locality')) {
                        city = component.long_name;
                    }
                }
            }

            return res.status(200).json({
                sessionInfo: {
                    parameters: {
                        ...sessionParameters,
                        city: city || sessionParameters.city || '',
                        sub_location: subLocation || sessionParameters.sub_location || sessionParameters.sublocation || ''
                    }
                },
                fulfillment_response: {
                    messages: [
                        {
                            text: {
                                text: [`📍 Location detected: ${subLocation ? subLocation + ', ' : ''}${city}`]
                            }
                        }
                    ]
                }
            });
        } catch (error) {
            console.error('Reverse Geocoding Error:', error.message);
            return res.status(200).json({
                sessionInfo: { parameters: { ...sessionParameters } }
            });
        }
    }

    // =========================================================================
    // FEATURE 2: Airtable Price Search & Basket Management (Default Search)
    // =========================================================================
    
    // Extract all parameters from Dialogflow CX session
    const product = (sessionParameters.product || '').trim();
    const city = (sessionParameters.city || '').trim();
    const subLocation = (sessionParameters.sub_location || sessionParameters.sublocation || '').trim();
    const brand = (sessionParameters.brand || '').trim();
    const flavour = (sessionParameters.flavour || sessionParameters.flavor || '').trim();
    const unit = (sessionParameters.unit || '').trim();

    // Retrieve existing cart/history from session parameters or initialize an empty array
    let cart = Array.isArray(sessionParameters.cart) ? sessionParameters.cart : [];

    try {
        let formulaConditions = [
            `FIND(LOWER("${product}"), LOWER(ARRAYJOIN({Product}, ",")))`,
            `FIND(LOWER("${city}"), LOWER(ARRAYJOIN({City}, ",")))`,
            `{Availability} = 'In Stock'`,
            `{Outdated Flag} = 'NO'`
        ];

        if (subLocation) {
            formulaConditions.push(`FIND(LOWER("${subLocation}"), LOWER(ARRAYJOIN({Sub_Location}, ",")))`);
        }

        if (brand && brand.toLowerCase() !== 'any') {
            formulaConditions.push(`FIND(LOWER("${brand}"), LOWER(ARRAYJOIN({Brand}, ",")))`);
        }

        if (flavour && flavour.toLowerCase() !== 'any') {
            formulaConditions.push(`FIND(LOWER("${flavour}"), LOWER(ARRAYJOIN({Flavour}, ",")))`);
        }

        if (unit && unit.toLowerCase() !== 'any') {
            formulaConditions.push(`FIND(LOWER("${unit}"), LOWER(ARRAYJOIN({Unit}, ",")))`);
        }

        const formula = `AND(${formulaConditions.join(', ')})`;

        const records = await base('Prices').select({
            filterByFormula: formula,
            sort: [{ field: 'Price USD', direction: 'asc' }]
        }).firstPage();

        let responseText = "";

        const unitLabel = (unit && unit.toLowerCase() !== 'any') ? `${unit} ` : '';
        const brandLabel = (brand && brand.toLowerCase() !== 'any') ? `${brand} ` : '';
        const flavourLabel = (flavour && flavour.toLowerCase() !== 'any') ? `${flavour} ` : '';
        const fullProductTitle = `${unitLabel}${brandLabel}${flavourLabel}${product}`.trim();
        const locationLabel = subLocation ? `${subLocation}, ${city}` : city;

        if (!records || records.length === 0) {
            responseText = `❌ Sorry, no live in-stock prices found for **${fullProductTitle}** in ${locationLabel}.\n\n`;
        } else {
            responseText = `📊 **Price Comparison: ${fullProductTitle}**\n📍 *${locationLabel}*\n\n`;
            const medals = ['🥇', '🥈', '🥉'];

            records.forEach((record, index) => {
                const medal = medals[index] || '🔹';

                const shopLookup = record.get('shop_name');
                const rawShop = record.get('Shop');
                let shopName = '';

                if (Array.isArray(shopLookup) && shopLookup.length > 0) {
                    shopName = shopLookup[0];
                } else if (typeof shopLookup === 'string' && shopLookup.trim() !== '') {
                    shopName = shopLookup;
                } else if (Array.isArray(rawShop) && rawShop.length > 0) {
                    shopName = rawShop[0];
                } else if (typeof rawShop === 'string') {
                    shopName = rawShop;
                }

                if (!shopName || shopName.startsWith('rec')) {
                    shopName = 'Store';
                }

                const price = Number(record.get('Price USD') || 0);
                const timestamp = record.get('Formatted_Timestamp') || '';
                const timeDisplay = timestamp ? ` _(Updated: ${timestamp})_` : '';

                responseText += `${medal} **${shopName}**: $${price.toFixed(2)}${index === 0 ? ' (Cheapest! 🥳)' : ''}${timeDisplay}\n`;

                if (index === 0) {
                    const cartItem = {
                        item: fullProductTitle,
                        shop: shopName,
                        price: price,
                        timestamp: timestamp
                    };
                    cart.push(cartItem);
                }
            });
        }

        let totalCost = cart.reduce((sum, entry) => sum + entry.price, 0);

        let cartSummary = "";
        if (cart.length > 0) {
            cartSummary += `\n──────────────────────────────\n🛒 **Your Saved Search Basket:**\n`;
            cart.forEach((c, i) => {
                cartSummary += `  ${i + 1}. ${c.item} - **${c.shop}**: $${c.price.toFixed(2)}${c.timestamp ? ` [${c.timestamp}]` : ''}\n`;
            });
            cartSummary += `\n💰 **TOTAL BUDGET COST: $${totalCost.toFixed(2)}**\n`;
        }

        responseText += `${cartSummary}\n💭 *Would you like to check another item or end here?*\n• Type a new item (e.g., "Sugar")\n• Type "Exit" or "Done" to finish`;

        return res.status(200).json({
            sessionInfo: {
                parameters: {
                    ...sessionParameters,
                    cart: cart
                }
            },
            fulfillment_response: {
                messages: [
                    {
                        text: {
                            text: [responseText]
                        }
                    }
                ]
            }
        });

    } catch (err) {
        console.error('Airtable Query Error:', err);
        return res.status(200).json({
            fulfillment_response: {
                messages: [
                    {
                        text: {
                            text: ["An error occurred while fetching prices. Please try again later."]
                        }
                    }
                ]
            }
        });
    }
});

const PORT = process.env.PORT || 8080;
app.listen(PORT, () => console.log(`🚀 Webhook active on port ${PORT}`));


    
});


// =========================================================================
// 4. NEW MAILGUN EMAIL INGESTION ROUTE
// =========================================================================
app.post('/api/email-ingest', upload.any(), async (req, res) => {
  try {
    const senderEmail = (req.body.sender || req.body.from || '').toLowerCase().trim();
    const subject = req.body.subject || '';
    const files = req.files || [];

    // 1. Find CSV File
    const csvFile = files.find(f => f.originalname && f.originalname.endsWith('.csv'));
    if (!csvFile) return res.status(200).send('No CSV attachment found.');

    // 2. Extract PIN from Subject
    const pinMatch = subject.match(/PIN:\s*(\d{4,6})/i);
    const providedPin = pinMatch ? pinMatch[1] : null;

    if (!providedPin) {
      await sendOutboundEmail(senderEmail, 'Update Failed: Missing PIN', 'Submission rejected: Missing PIN in subject.');
      return res.status(200).send('Missing PIN');
    }

    // 3. Authenticate Shop Credentials against "Shops" Table
    const shopFormula = encodeURIComponent(`AND({Authorized Email} = '${senderEmail}', {Security PIN} = '${providedPin}', {Active} = 1)`);
    const shopRes = await fetch(`https://api.airtable.com/v0/${BASE_ID}/Shops?filterByFormula=${shopFormula}`, {
      headers: { Authorization: `Bearer ${AIRTABLE_TOKEN}` }
    });
    const shopData = await shopRes.json();

    if (!shopData.records || shopData.records.length === 0) {
      await sendOutboundEmail(senderEmail, 'Update Failed', 'Unauthorized email or invalid PIN.');
      return res.status(200).send('Unauthorized');
    }

    const shop = shopData.records[0].fields;
    const shopId = shop['Shop ID'];
    const city = shop['City'] || '';
    const subLocation = shop['Sub Location'] || '';

    // 4. Archive Historical Prices in "Prices" Table
    const oldFormula = encodeURIComponent(`AND({Shop ID} = '${shopId}', {Outdated Flag} = 'NO')`);
    const oldRes = await fetch(`https://api.airtable.com/v0/${BASE_ID}/Prices?filterByFormula=${oldFormula}`, {
      headers: { Authorization: `Bearer ${AIRTABLE_TOKEN}` }
    });
    const oldData = await oldRes.json();

    if (oldData.records && oldData.records.length > 0) {
      const archiveBatch = oldData.records.map(r => ({ id: r.id, fields: { 'Outdated Flag': 'YES' } }));
      for (let i = 0; i < archiveBatch.length; i += 10) {
        await fetch(`https://api.airtable.com/v0/${BASE_ID}/Prices`, {
          method: 'PATCH',
          headers: { Authorization: `Bearer ${AIRTABLE_TOKEN}`, 'Content-Type': 'application/json' },
          body: JSON.stringify({ records: archiveBatch.slice(i, i + 10) })
        });
      }
    }

    // 5. Parse CSV Buffer & Write Clean Items
    const csvText = csvFile.buffer.toString('utf-8');
    const lines = csvText.split(/\r?\n/);
    const headers = lines[0].split(',').map(h => h.trim().toLowerCase());

    const newRecords = [];
    for (let i = 1; i < lines.length; i++) {
      if (!lines[i].trim()) continue;
      const cols = lines[i].split(',').map(c => c.trim());

      const product = cols[headers.indexOf('product')] || '';
      const brand = cols[headers.indexOf('brand')] || '';
      const flavour = cols[headers.indexOf('flavour')] || cols[headers.indexOf('flavor')] || '';
      const unit = cols[headers.indexOf('unit')] || 'Each';
      const rawPrice = cols[headers.indexOf('price_usd')] || cols[headers.indexOf('price')] || '0';
      const cleanPrice = parseFloat(rawPrice.replace(/[^0-9.]/g, ''));

      if (product && !isNaN(cleanPrice) && cleanPrice > 0) {
        newRecords.push({
          fields: {
            'Shop ID': [shopData.records[0].id],
            'Product': product,
            'Brand': brand,
            'Flavour': flavour,
            'Unit': unit,
            'Price': cleanPrice,
            'City': city,
            'Sub Location': subLocation,
            'Availability': 'In Stock',
            'Outdated Flag': 'NO',
            'Status': 'Approved'
          }
        });
      }
    }

    for (let i = 0; i < newRecords.length; i += 10) {
      await fetch(`https://api.airtable.com/v0/${BASE_ID}/Prices`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${AIRTABLE_TOKEN}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ records: newRecords.slice(i, i + 10) })
      });
    }

    await sendOutboundEmail(senderEmail, 'Update Successful', `Processed ${newRecords.length} items for Shop ID ${shopId}.`);
    return res.status(200).send('Ingestion Complete');

  } catch (error) {
    console.error('[Email Ingest Error]:', error);
    return res.status(500).send('Internal Server Error');
  }
});


// =========================================================================
// 5. NEW ADMIN ONBOARDING ROUTE
// =========================================================================
app.post('/api/admin/stores', async (req, res) => {
  try {
    const authHeader = req.headers.authorization;
    if (!authHeader || authHeader !== `Bearer ${ADMIN_API_KEY}`) {
      return res.status(401).json({ error: 'Unauthorized' });
    }

    const { shopId, shopName, managerEmail, city, subLocation } = req.body;
    const generatedPin = crypto.randomInt(1000, 10000).toString();

    const airtableRes = await fetch(`https://api.airtable.com/v0/${BASE_ID}/Shops`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${AIRTABLE_TOKEN}`,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({
        records: [{
          fields: {
         //  ==THIS LINE OF CODE IS TEMPORALILY DISABLED TO ALLOW AUTO INCREMENT OF SHOPID IN AIRTABLE =='Shop ID': shopId ? (parseInt(shopId, 10) || shopId) : '',
            'Shop Name': shopName ? String(shopName).trim() : '',
            'Authorized Email': managerEmail ? String(managerEmail).toLowerCase().trim() : '',
            'Security PIN': generatedPin,
            'City': city ? String(city).trim() : '',
            'sub_location': subLocation ? String(subLocation).trim() : '',
            'Active': true
          }
        }]
      })
    });

    if (!airtableRes.ok) {
    const errorBody = await airtableRes.text();
    console.error("Airtable API Error Details:", errorBody);
    throw new Error('Failed to create shop in Airtable');
}

    const emailBody = `Welcome ${shopName}!\n\nShop ID: ${shopId}\nSecurity PIN: ${generatedPin}\n\nTo submit price updates, send a CSV attachment to updates@${MAILGUN_DOMAIN} with Subject: "Weekly Update - PIN: ${generatedPin}"`;
    await sendOutboundEmail(managerEmail, `Shop Setup - PIN: ${generatedPin}`, emailBody);

    return res.status(201).json({ status: 'Success', shopId, securityPin: generatedPin });
  } catch (err) {
    console.error('[Onboarding Error]:', err);
    return res.status(500).json({ error: 'Onboarding failed.' });
  }
});


// Helper: Outbound Mailgun Sender
async function sendOutboundEmail(to, subject, textBody) {
  try {
    const form = new FormData();
    form.append('from', `PriceCheck Updates <postmaster@${MAILGUN_DOMAIN}>`);
    form.append('to', to);
    form.append('subject', subject);
    form.append('text', textBody);

    const auth = Buffer.from(`api:${MAILGUN_API_KEY}`).toString('base64');
    await fetch(`https://api.mailgun.net/v3/${MAILGUN_DOMAIN}/messages`, {
      method: 'POST',
      headers: { Authorization: `Basic ${auth}` },
      body: form
    });
  } catch (err) {
    console.error('[Mailgun Outbound Error]:', err);
  }
}
// =========================================================================
// PIN RECOVERY & OTP ENDPOINTS
// =========================================================================

// Temporary in-memory OTP storage (For MVP)
const otpStore = new Map();

// Helper to generate 6-digit numeric OTP
function generateOTP() {
    return Math.floor(100000 + Math.random() * 900000).toString();
}

// 1. REQUEST OTP ENDPOINT
app.post('/api/auth/pin-reset-request', async (req, res) => {
    try {
        const { email } = req.body;
        if (!email) {
            return res.status(400).json({ success: false, message: 'Email is required' });
        }

        const otp = generateOTP();
        
        // Store in memory with 15-minute expiration
        otpStore.set(email.toLowerCase(), {
            otp,
            expiresAt: Date.now() + 15 * 60 * 1000
        });

        console.log(`[OTP Generated] For: ${email} | Code: ${otp}`);

        // Send OTP via Mailgun using your existing outbound sender
        await sendOutboundEmail(
            email.toLowerCase(), 
            "PriceCheck - PIN Reset Verification Code", 
            `Your secure 6-digit PIN recovery verification code is: ${otp}\n\nThis code expires in 15 minutes.`
        );

        return res.status(200).json({ success: true, message: 'Verification OTP sent successfully via Mailgun' });
    } catch (err) {
        console.error('Error in pin-reset-request:', err);
        return res.status(500).json({ success: false, message: err.message });
    }
});

// 2. VERIFY OTP ENDPOINT
app.post('/api/auth/pin-reset-verify', async (req, res) => {
    try {
        const { email, otp } = req.body;
        const storedRecord = otpStore.get(email?.toLowerCase());

        if (!storedRecord || storedRecord.otp !== otp || Date.now() > storedRecord.expiresAt) {
            return res.status(400).json({ success: false, message: 'Invalid or expired OTP code' });
        }

        return res.status(200).json({ success: true, message: 'OTP verified successfully' });
    } catch (err) {
        console.error('Error in pin-reset-verify:', err);
        return res.status(500).json({ success: false, message: err.message });
    }
});

// 3. UPDATE PIN ENDPOINT (Updates Airtable)
app.post('/api/auth/pin-reset-update', async (req, res) => {
    try {
        const { email, otp, newPin } = req.body;
        const storedRecord = otpStore.get(email?.toLowerCase());

        if (!storedRecord || storedRecord.otp !== otp || Date.now() > storedRecord.expiresAt) {
            return res.status(400).json({ success: false, message: 'Session expired. Please request a new OTP.' });
        }

        if (!newPin || newPin.length !== 4) {
            return res.status(400).json({ success: false, message: 'Security PIN must be exactly 4 digits' });
        }

        // Initialize Airtable base connection
        const base = new Airtable({ apiKey: process.env.AIRTABLE_TOKEN }).base(process.env.AIRTABLE_BASE_ID || "appwQZHT1w1pDBUa");

        // Find the store record by email
        const records = await base('Shops').select({
            filterByFormula: `{Authorized Email} = '${email}'`
        }).firstPage();

        if (records.length === 0) {
            return res.status(404).json({ success: false, message: 'Shop authorized email not found in Airtable records' });
        }

        const recordId = records[0].id;

        // Update the Security PIN field in Airtable
        await base('Shops').update(recordId, {
            "Security PIN": newPin
        });

        // Clear the used OTP from memory
        otpStore.delete(email.toLowerCase());

        return res.status(200).json({ success: true, message: 'Security PIN successfully updated in Airtable' });
    } catch (err) {
        console.error('Error in pin-reset-update:', err);
        return res.status(500).json({ success: false, message: err.message });
    }
});

// SECURE BULK PRICE SUBMISSION ENDPOINT
app.post('/api/prices/bulk-submit', async (req, res) => {
    try {
        const { email, pin, updates } = req.body;

        if (!email || !pin || !updates || !Array.isArray(updates)) {
            return res.status(400).json({ success: false, message: 'Missing required fields or invalid updates format.' });
        }

        // 1. Authenticate Shop Manager
        const shops = await base('Shops').select({
            filterByFormula: `{Authorized Email} = '${email}'`,
            maxRecords: 1
        }).firstPage();

        if (shops.length === 0) {
            return res.status(401).json({ success: false, message: 'Unauthorized email address.' });
        }

        const shopRecord = shops[0];
        const storedPin = shopRecord.get('Security PIN');

        if (String(storedPin) !== String(pin)) {
            return res.status(401).json({ success: false, message: 'Invalid security PIN.' });
        }

        // 2. Process and Translate Product IDs to Airtable Record IDs
        const airtablePayload = [];
        for (const item of updates) {
            // Look up the product where the AutoNumber/Product field matches item.productId
            const productsRes = await base('Products').select({
              filterByFormula: `{Product} = '${item.productId}'`, // Restored quotes for text-based product matching
                maxRecords: 1
            }).firstPage();

            if (productsRes.length === 0) {
                return res.status(400).json({ success: false, message: `Product ID ${item.productId} not found in catalog.` });
            }

            const realProductRecordId = productsRes[0].id; // Internal Airtable record ID

            airtablePayload.push({
                fields: {
                    "Shop": [shopRecord.id],          // Linked Shop record
                    "Product": [realProductRecordId], // Translated linked Product record ID
                    "Price USD": Number(item.newPrice),   // Changed "Price" to match exact column name in the Prices table      
                  //  "Last Modified": new Date().toISOString() ==== This line is nolonger neccessary as Airtable is updating it automatically 
                }
            });
        }

        // 3. Batch Create Records in Airtable (Handles Airtable's 10-record limit per batch)
        const chunkSize = 10;
        for (let i = 0; i < airtablePayload.length; i += chunkSize) {
            const chunk = airtablePayload.slice(i, i + chunkSize);
            await base('Prices').create(chunk);
        }

        console.log(`[Bulk Price Update Authorized] Manager ${email} successfully updated ${airtablePayload.length} items.`);
        return res.status(200).json({ 
            success: true, 
            message: `Successfully processed ${airtablePayload.length} price updates`, 
            count: airtablePayload.length 
        });

    } catch (error) {
        console.error('Bulk submission error:', error);
        return res.status(500).json({ success: false, message: error.message });
    }
});


// 1. Request OTP Endpoint
app.post('/api/auth/request-otp', async (req, res) => {
    try {
        const { email } = req.body;
        if (!email) return res.status(400).json({ success: false, message: 'Email is required.' });

        // Find shop by email
        const shops = await base('Shops').select({
            filterByFormula: `{Authorized Email} = '${email}'`,
            maxRecords: 1
        }).firstPage();

        if (shops.length === 0) {
            return res.status(404).json({ success: false, message: 'Manager email not found.' });
        }

        const shopRecord = shops[0];
        
        // Generate 6-digit OTP & 10-minute expiry
        const otp = Math.floor(100000 + Math.random() * 900000).toString();
        const otpExpiry = new Date(Date.now() + 10 * 60 * 1000).toISOString();

        // Save OTP to Airtable record
        await base('Shops').update(shopRecord.id, {
            "OTP": otp,
            "OTP Expiry": otpExpiry
        });

       // Save OTP to Airtable record
        await base('Shops').update(shopRecord.id, {
            "OTP": otp,
            "OTP Expiry": otpExpiry
        });

        // Send Email via Resend
        await resend.emails.send({
            from: 'onboarding@resend.dev',
            to: email,
            subject: 'Your PriceCheck Security PIN Recovery OTP',
            html: `<p>Your One-Time Password (OTP) for PIN recovery is: <strong>${otp}</strong>. It expires in 10 minutes.</p>`
        });

        res.json({ success: true, message: 'OTP sent successfully to your email.' });
    } catch (error) {
        console.error('OTP Request Error:', error);
        res.status(500).json({ success: false, message: 'Internal server error sending OTP.' });
    }
});

// 2. Verify OTP & Reset PIN Endpoint
app.post('/api/auth/reset-pin', async (req, res) => {
    try {
        const { email, otp, newPin } = req.body;
        if (!email || !otp || !newPin) {
            return res.status(400).json({ success: false, message: 'All fields are required.' });
        }
       // 1. In /api/auth/request-otp and /api/auth/reset-pin
        const shops = await base('Shops').select({
            filterByFormula: `{Authorized Email} = '${email}'`,
            maxRecords: 1
        }).firstPage();

        if (shops.length === 0) {
            return res.status(404).json({ success: false, message: 'Manager email not found.' });
        }

        const shopRecord = shops[0];
        const storedOtp = shopRecord.get('OTP');
        const expiryTime = new Date(shopRecord.get('OTP Expiry'));

        // Validate OTP and Expiry
        if (!storedOtp || storedOtp !== otp.trim()) {
            return res.status(401).json({ success: false, message: 'Invalid OTP code.' });
        }

        if (new Date() > expiryTime) {
            return res.status(401).json({ success: false, message: 'OTP has expired. Please request a new one.' });
        }

        // Update PIN and clear OTP fields
        await base('Shops').update(shopRecord.id, {
            "Security PIN": newPin.trim(),
            "OTP": "",
            "OTP Expiry": null
        });

        res.json({ success: true, message: 'Security PIN successfully reset!' });
    } catch (error) {
        console.error('PIN Reset Error:', error);
        res.status(500).json({ success: false, message: 'Internal server error resetting PIN.' });
    }
});

// Admin Endpoint to Create a New Shop with complete fields
app.post('/api/admin/create-shop', async (req, res) => {
    try {
        const { 
            shopId, 
            shopName, 
            managerName, 
            authorizedEmail, 
            contactPhone, 
            landlineNumber,
            city, 
            sublocation, 
            initialPin 
        } = req.body;

        // Verify Admin Key
        const adminKey = req.headers['x-admin-key'] || req.body.adminKey;
        if (!adminKey || adminKey !== process.env.ADMIN_SECRET_KEY) {
            return res.status(401).json({ success: false, message: 'Unauthorized admin access.' });
        }

        if (!shopName || !authorizedEmail) {
            return res.status(400).json({ success: false, message: 'Shop Name and Authorized Email are required.' });
        }

        // Create record in Airtable Shops table with exact column names
        const createdRecords = await base('Shops').create([
            {
                fields: {
                  //  "Shop ID": shopId ? parseInt(shopId, 10) : undefined,
                    "Shop Name": shopName,
                    "Manager Fullname": managerName || '',
                    "Authorized Email": authorizedEmail,
                    "Contact Phone": contactPhone || '',
                    "Landline Number": landlineNumber || '', // Added Landline field
                    "City": city || '',
                    "sub_location": sublocation || '',
                    "Security PIN": initialPin || '1234',
                    "Active": true, // Maintains active state functionality
                    "Failed Attempts": 0
                }
            }
        ]);

        return res.json({ 
            success: true, 
            message: `Shop : ${shopName} registered successfully!`,
            recordId: createdRecords[0].id 
        });

    } catch (error) {
        console.error('Create shop error:', error);
        return res.status(500).json({ success: false, message: 'Internal server error creating shop.' });
    }
});



// Update Shop Record Endpoint (Protected by Master Admin Key)
app.post('/api/admin/update-shop', async (req, res) => {
    try {
        const { adminKey, recordId, managerName, authorizedEmail, contactPhone, landlineNumber, city, sublocation, status } = req.body;

        if (!adminKey || adminKey !== process.env.ADMIN_SECRET_KEY) {
            return res.status(401).json({ success: false, message: 'Unauthorized master admin key.' });
        }

        if (!recordId) {
            return res.status(400).json({ success: false, message: 'Shop record ID is required.' });
        }

        // Update the record in Airtable
        const updatedRecord = await base('Shops').update(recordId, {
            "Manager Fullname": managerName,
            "Authorized Email": authorizedEmail,
            "Contact Phone": contactPhone,
            "Landline Number": landlineNumber,
            "City": city,
            "sub_location": sublocation,
            "Status": status
        });

        return res.json({ 
            success: true, 
            message: `Shop records updated successfully!`, 
            shopId: updatedRecord.id 
        });

    } catch (error) {
        console.error('Update shop error:', error);
        return res.status(500).json({ success: false, message: 'Internal server error updating shop records.' });
    }
});

app.post('/api/admin/register-user', async (req, res) => {
    try {
        const { adminKey, fullname, email, password, role ,createdDate} = req.body;

        if (!adminKey || adminKey !== process.env.ADMIN_SECRET_KEY) {
            return res.status(401).json({ success: false, message: 'Unauthorized master admin key.' });
        }

        const createdRecords = await base('SystemUsers').create([
            {
                fields: {
                    "Fullname": fullname,
                    "Email": email,
                    "Password": password, // Note: In production, hash this with bcrypt!
                    "Role": role || 'Support',
                    "Active": true,
                    "Created Date":createdDate
                }
            }
        ]);

        return res.json({ 
            success: true, 
            message: `System user ${fullname} created successfully!` 
        });
    } catch (error) {
        console.error('Register user error:', error);
        return res.status(500).json({ success: false, message: 'Internal server error creating user.' });
    }
});

// >>> ADD YOUR NEW DELETE ROUTE RIGHT HERE <<<
app.delete('/api/admin/system-users/:id', verifyAdminKey, async (req, res) => {
    try {
        const userId = req.params.id;
        await base('SystemUsers').destroy(userId);
        res.json({ success: true, message: 'User deleted successfully' });
    } catch (err) {
        console.error('Airtable delete error:', err);
        res.status(500).json({ success: false, error: err.message });
    }
});

// Update System User Endpoint (Protected by Master Admin Key)
app.post('/api/admin/update-system-user', async (req, res) => {
    try {
        const { adminKey, userId, fullname, email, role, activeState } = req.body;

        if (!adminKey || adminKey !== process.env.ADMIN_SECRET_KEY) {
            return res.status(401).json({ success: false, message: 'Unauthorized master admin key.' });
        }

        if (!userId) {
            return res.status(400).json({ success: false, message: 'User record ID is required.' });
        }

        // Update the record in Airtable SystemUsers table
        const updatedRecord = await base('SystemUsers').update(userId, {
            "Fullname": fullname,
            "Email": email,
            "Role": role,
            "Active": activeState
        });

        return res.json({ 
            success: true, 
            message: `System user ${fullname || 'record'} updated successfully!`, 
            userId: updatedRecord.id 
        });

    } catch (error) {
        console.error('Update system user error:', error);
        return res.status(500).json({ success: false, message: 'Internal server error updating user.' });
    }
});

// ==========================================
// SECURITY-DRIVEN ADMIN API ENDPOINTS
// ==========================================

// 1. Analytics & Reporting Hub Metrics
app.get('/api/admin/analytics', async (req, res) => {
    try {
        const adminKey = req.headers['x-admin-key'];
        if (!adminKey || adminKey !== process.env.ADMIN_SECRET_KEY) {
            return res.status(401).json({ success: false, message: 'Unauthorized.' });
        }

        // Fetch shops and system users from Airtable
        const shops = await base('Shops').select().all();
        const users = await base('SystemUsers').select().all();

        const totalShops = shops.length;
        const activeShops = shops.filter(s => s.get('Active') === true || s.get('Status') === 'Active').length;
        const lockedShops = shops.filter(s => s.get('Status') === 'Disabled' || (s.get('Failed Attempts') || 0) >= 3).length;
        const totalSystemUsers = users.length;

        return res.json({
            success: true,
            metrics: {
                totalShops,
                activeShops,
                lockedShops,
                totalSystemUsers
            }
        });
    } catch (error) {
        console.error('Analytics error:', error);
        return res.status(500).json({ success: false, message: 'Error fetching analytics.' });
    }
});

// 2. Fetch All Shops (For Oversight & Unlock Panel)
app.get('/api/admin/shops', async (req, res) => {
    try {
        const adminKey = req.headers['x-admin-key'];
        if (!adminKey || adminKey !== process.env.ADMIN_SECRET_KEY) {
            return res.status(401).json({ success: false, message: 'Unauthorized.' });
        }

        const records = await base('Shops').select().all();
        const shops = records.map(record => ({
            id: record.id,
            shopId: record.get('Shop ID'),
            shopName: record.get('Shop Name'),
            managerName: record.get('Manager Fullname') || '',
            email: record.get('Authorized Email'),
            status: record.get('Status') || 'Active',
            failedAttempts: record.get('Failed Attempts') || 0,
            city: record.get('City') || ''
        }));

        return res.json({ success: true, shops });
    } catch (error) {
        console.error('Fetch shops error:', error);
        return res.status(500).json({ success: false, message: 'Error fetching shops.' });
    }
});

// Unlock a locked shop and reset failed PIN attempts
app.post('/api/admin/shops/:id/unlock', async (req, res) => {
    try {
        const adminKey = req.headers['x-admin-key'] || req.body?.adminKey;
        if (!adminKey || adminKey !== process.env.ADMIN_SECRET_KEY) {
            return res.status(401).json({ success: false, message: 'Unauthorized: Invalid admin key.' });
        }

        const shopId = req.params.id;
        if (!shopId) {
            return res.status(400).json({ success: false, message: 'Shop ID is required.' });
        }

        // 1. Fetch current shop record first
        const record = await base('Shops').find(shopId);
        const currentStatus = record.get('Status') || 'Active';
        const failedAttempts = Number(record.get('Failed Attempts') || 0);

        // 2. Reject if the shop is not locked and has 0 failed attempts
        if (currentStatus !== 'Locked' && failedAttempts === 0) {
            return res.status(400).json({
                success: false,
                message: 'This shop is already active and not locked out.'
            });
        }

        // 3. Otherwise, unlock and reset failed attempts
        await base('Shops').update(shopId, {
            'Status': 'Active',
            'Failed Attempts': 0
        });

        return res.json({
            success: true,
            message: 'Shop unlocked and failed attempts reset to 0.'
        });
    } catch (error) {
        console.error('Error unlocking shop in Airtable:', error);
        return res.status(500).json({
            success: false,
            message: error.message || 'Failed to unlock shop.'
        });
    }
});
// 1. Fetch All System Users (GET)
app.get('/api/admin/system-users', verifyAdminKey, async (req, res) => {
    try {
        const records = await base('SystemUsers').select().all();
        const users = records.map(record => ({
            id: record.id,
            fullname: record.fields.FullName || record.fields.Fullname || '',
            email: record.fields.Email || '',
            role: record.fields.Role || 'Support',
            // Checkbox fields in Airtable return true when checked, and undefined when unchecked
            active: record.fields.Active === true
        }));
        res.json({ success: true, users });
    } catch (err) {
        console.error('Error fetching users:', err);
        res.status(500).json({ success: false, error: err.message });
    }
});
// Ensure body parser is active near the top of your backend index.js:
// app.use(express.json());

// 2. Update User Status / Toggle (PATCH)
app.patch('/api/admin/system-users/:id', verifyAdminKey, async (req, res) => {
    try {
        const userId = req.params.id;
        const { active } = req.body; // Expects boolean true/false

        await base('SystemUsers').update(userId, {
            "Active": Boolean(active) 
        });

        res.json({ success: true, message: 'User status updated successfully' });
    } catch (err) {
        console.error('Airtable status update error:', err);
        res.status(500).json({ success: false, error: err.message });
    }
});





// =========================================================================
// 6. SERVER LISTEN
// =========================================================================

app.listen(PORT, '0.0.0.0', () => {
    console.log(`Server listening on port ${PORT}`);
});
