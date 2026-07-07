import { chromium } from "playwright";
import fs from "fs/promises";
import path from "path";

const TARGET_URL =
    "https://us-store.msi.com/Motherboards/Intel-Platform-Motherboard/INTEL-Z890/MAG-Z890-TOMAHAWK-WIFI";

function cleanText(text) {
    return text?.replace(/\s+/g, " ").trim() || null;
}

function normalizePrice(text) {
    if (!text) return null;

    const value = text.replace(/[^0-9.]/g, "");

    return value ? Number(value) : null;
}

async function getText(page, selectors) {
    for (const selector of selectors) {
        const text = await page.locator(selector).first().innerText().catch(() => null);

        if (cleanText(text)) {
            return cleanText(text);
        }
    }

    return null;
}

async function getAttr(page, selectors, attr) {
    for (const selector of selectors) {
        const value = await page.locator(selector).first().getAttribute(attr).catch(() => null);

        if (value) {
            return value;
        }
    }

    return null;
}

async function main() {
    const browser = await chromium.launch({
        headless: false
    });

    const context = await browser.newContext({
        userAgent:
            "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/149.0.0.0 Safari/537.36",
        viewport: {
            width: 1366,
            height: 768
        },
        locale: "en-US"
    });

    const page = await context.newPage();

    try {
        await page.goto(TARGET_URL, {
            waitUntil: "domcontentloaded",
            timeout: 60000
        });

        await page.waitForTimeout(5000);

        if ((await page.title()).includes("Access Denied")) {
            throw new Error("Access Denied page was returned by MSI.");
        }

        const bodyText = await page.locator("body").innerText().catch(() => "");

        const title = await getText(page, [
            ".crop-text-2.title",
            ".title",
            "h1"
        ]);

        if (!title || title === "Access Denied") {
            await page.screenshot({ path: "debug-page.png", fullPage: true });
            throw new Error("Product title was not found. Check debug-page.png");
        }

        const url = page.url();

        const item_id = await getAttr(page, ['[name="product_id"]'], "value");

        const brand = "MSI";

        const description =
            cleanText(await getAttr(page, ['meta[name="description"]'], "content")) ||
            cleanText(await getAttr(page, ['meta[property="og:description"]'], "content"));

        const oldPriceText = await getText(page, [
            ".prices-old",
            ".price_old",
            ".old-price",
            "[class*='old'][class*='price']"
        ]);

        const newPriceText = await getText(page, [
            ".prices-new",
            ".price_new",
            ".new-price",
            ".special-price",
            "[class*='new'][class*='price']",
            "[class*='special'][class*='price']"
        ]);

        let price = normalizePrice(oldPriceText);
        let sale_price = normalizePrice(newPriceText);

        if (!price && !sale_price) {
            const prices = [...bodyText.matchAll(/\$\s?\d+(?:\.\d{2})?/g)]
                .map((match) => normalizePrice(match[0]))
                .filter(Boolean);

            price = prices[0] || null;
            sale_price = prices[1] || null;
        }

        const allCategories = await page.locator(".breadcrumb li").evaluateAll((items) => {
            return items.map((item) => {
                const link = item.querySelector("a");

                return {
                    name: (link ? link.textContent : item.textContent)?.replace(/\s+/g, " ").trim() || null,
                    url: link ? link.href : null
                };
            });
        }).catch(() => []);

        const category_tree = allCategories.slice(1, -1);

        const product_category = category_tree.length
            ? category_tree.map((item) => item.name).join(" > ")
            : null;

        let availability = null;

        if (/in stock/i.test(bodyText)) {
            availability = "in_stock";
        } else if (/out of stock|sold out/i.test(bodyText)) {
            availability = "out_of_stock";
        } else if (/pre[- ]?order/i.test(bodyText)) {
            availability = "pre_order";
        }

        const image_url = await getAttr(page, ["#imagePopup"], "src");

        const additional_image_urls = [
            ...new Set(
                await page.locator(".product-detail-thumb-bto").evaluateAll((images) =>
                    images
                        .map((img) => img.getAttribute("popup_img") || img.getAttribute("src"))
                        .filter(Boolean)
                ).catch(() => [])
            )
        ].filter((img) => img !== image_url);

        const specs = await page.locator("table tbody tr").evaluateAll((rows) => {
            return rows
                .map((row) => ({
                    name: row.querySelector("th")?.innerText?.replace(/\s+/g, " ").trim() || null,
                    value: row.querySelector("td")?.innerText?.replace(/\s+/g, " ").trim() || null
                }))
                .filter((spec) => spec.name);
        }).catch(() => []);

        const mpn =
            specs.find((spec) => spec.name?.toLowerCase() === "manufacturer number")?.value || null;

        const gtin =
            specs.find((spec) =>
                ["gtin", "upc", "ean"].includes(spec.name?.toLowerCase())
            )?.value || null;

        const ratingText = await getText(page, [
            "[class*='rating']",
            "[class*='star']",
            ".rating",
            ".stars"
        ]);

        const star_rating = ratingText
            ? Number(ratingText.match(/\d+(\.\d+)?/)?.[0]) || null
            : null;

        const reviewText = await getText(page, [
            "text=/review|reviews/i"
        ]);

        const review_count = reviewText
            ? Number(reviewText.match(/\d+/)?.[0]) || null
            : null;

        const product = {
            url,
            item_id,
            title,
            brand,
            product_category,
            category_tree,
            description,
            price,
            sale_price,
            availability,
            image_url,
            additional_image_urls,
            specs,
            star_rating,
            review_count,
            gtin,
            mpn,
            scraped_at: new Date().toISOString()
        };

        const outputDir = path.join(process.cwd(), "output");

        await fs.mkdir(outputDir, { recursive: true });

        await fs.writeFile(
            path.join(outputDir, "product.json"),
            JSON.stringify(product, null, 2),
            "utf8"
        );

        console.log("Done. Saved to output/product.json");
    } catch (error) {
        console.error("Scraping failed:", error.message);
    } finally {
        await browser.close();
    }
}

main();