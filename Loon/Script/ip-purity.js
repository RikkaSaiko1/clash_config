/*
 * ip-purity.js — Loon 通用脚本（Generic Script）
 *
 * 从 7 个 IP 纯净度站点聚合查询指定 IP（默认：当前节点的出口 IP）：
 *   CleanIP / CheckMyIP / cdnping / IPPure / Net.Coffee / ping123 / IPFinal
 *
 * 触发方式：Loon 节点列表长按任意节点 -> 「IP 纯净度检测 / IP 解锁能力检测 / 入口落地查询」
 * 长按节点时从 $environment.params.node / nodeInfo 读取节点名，检测请求固定走该节点。
 * 需要 Loon 3.5.1 Build 988+（IPFinal 的响应解密使用 $crypto.aes）。
 */

'use strict';

// 预设模式：仅 ip-purity-unlock.js / ip-purity-route.js 两个入口文件会把它改为
// 'unlock' / 'route'，主文件保持空字符串（纯净度检测）。
var PRESET_MODE = '';

var ARG = {};
function parseArgString(str) {
    var out = {};
    if (typeof str !== 'string') return out;
    str = str.trim();
    if ((str.charAt(0) === '"' && str.charAt(str.length - 1) === '"') || (str.charAt(0) === "'" && str.charAt(str.length - 1) === "'")) {
        str = str.slice(1, -1);
    }
    var parts = str.split(/[&;,?]/);
    for (var i = 0; i < parts.length; i++) {
        var part = parts[i].trim();
        if (!part || part.indexOf('=') === -1) continue;
        var eq = part.indexOf('=');
        var k = part.slice(0, eq).trim();
        var v = part.slice(eq + 1).trim();
        try { k = decodeURIComponent(k); } catch (e1) {}
        try { v = decodeURIComponent(v); } catch (e2) {}
        if (k) out[k] = v;
    }
    return out;
}
function mergeArgPairs(obj) {
    if (!obj || typeof obj !== 'object') return;
    for (var k in obj) {
        if (!Object.prototype.hasOwnProperty.call(obj, k)) continue;
        var v = obj[k];
        if (typeof v !== 'string' || !/[&;,?]/.test(v) || v.indexOf('=') === -1) continue;
        // 兼容旧版把多个 k=v 拼在同一个字符串里的参数形式
        var nested = parseArgString(v);
        var firstKey = k;
        var firstVal = v;
        var sepAt = firstVal.search(/[&;,?]/);
        if (sepAt !== -1) firstVal = firstVal.slice(0, sepAt);
        if (firstVal.indexOf('=') !== -1) {
            var fv = parseArgString(firstVal);
            for (var fk in fv) if (Object.prototype.hasOwnProperty.call(fv, fk)) ARG[fk] = fv[fk];
        } else {
            ARG[firstKey] = firstVal;
        }
        for (var nk in nested) if (Object.prototype.hasOwnProperty.call(nested, nk)) ARG[nk] = nested[nk];
    }
}
if (typeof $argument === 'string') {
    var parsedArg = parseArgString($argument);
    for (var pk in parsedArg) if (Object.prototype.hasOwnProperty.call(parsedArg, pk)) ARG[pk] = parsedArg[pk];
} else if (typeof $argument === 'object' && $argument !== null) {
    for (var ak in $argument) if (Object.prototype.hasOwnProperty.call($argument, ak)) ARG[ak] = $argument[ak];
    mergeArgPairs($argument);
}
function argBool(v) {
    if (v === true || v === 1) return true;
    var s = String(v == null ? '' : v).trim().toLowerCase();
    return s === 'true' || s === '1' || s === 'yes' || s === 'on';
}
var MODE = String(PRESET_MODE || ARG.mode || '').trim().toLowerCase();
var CONFIG = {
    timeoutMs: Math.max(1000, Math.min(30000, (Number(ARG.timeoutSec) || 10) * 1000)),
    debug: argBool(ARG.debugLog),
    targetIP: (typeof ARG.targetIP === 'string') ? ARG.targetIP.trim() : '',
    maskIP: argBool(ARG.maskIP),
    mcpToken: (typeof ARG.mcpToken === 'string') ? ARG.mcpToken.trim() : ''
};

var ENV = (typeof $environment !== 'undefined' && $environment) ? $environment : {};
var PARAMS = ENV.params || {};
function normalizeNodeInfo(raw) {
    if (!raw) return null;
    if (typeof raw === 'string') {
        var s = raw.trim();
        if (!s) return null;
        if (s.charAt(0) === '{') {
            try {
                var parsed = JSON.parse(s);
                if (parsed && typeof parsed === 'object') return parsed;
            } catch (e) {}
        }
        return { name: s };
    }
    return typeof raw === 'object' ? raw : null;
}
var NODE_INFO = normalizeNodeInfo(PARAMS.nodeInfo);
var RAW_NODE = (typeof PARAMS.node === 'string' && PARAMS.node) ? PARAMS.node : (NODE_INFO || normalizeNodeInfo(PARAMS.node));
var NODE_NAME = '';
if (typeof RAW_NODE === 'string') NODE_NAME = RAW_NODE;
else if (RAW_NODE && typeof RAW_NODE === 'object') NODE_NAME = RAW_NODE.name || RAW_NODE.node || RAW_NODE.id || '';
NODE_NAME = String(NODE_NAME || '').trim();
if (!NODE_NAME && PARAMS.policyGroup) NODE_NAME = String(PARAMS.policyGroup);

var UA = 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_6 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.6 Mobile/15E148 Safari/604.1';

function dbg(message) {
    if (CONFIG.debug) console.log('[IP-Purity] ' + message);
}

function getHeader(headers, name) {
    if (!headers) return '';
    var wanted = String(name).toLowerCase();
    for (var k in headers) {
        if (Object.prototype.hasOwnProperty.call(headers, k) && String(k).toLowerCase() === wanted) {
            var v = headers[k];
            return Array.isArray(v) ? v[0] : (v == null ? '' : String(v));
        }
    }
    return '';
}

/* ------------------------------------------------------------------ */
/* UTF-8 / bytes helpers                                               */
/* ------------------------------------------------------------------ */

function utf8Encode(str) {
    str = String(str);
    var out = [];
    for (var i = 0; i < str.length; i++) {
        var c = str.charCodeAt(i);
        if (c < 0x80) {
            out.push(c);
        } else if (c < 0x800) {
            out.push(0xc0 | (c >> 6), 0x80 | (c & 0x3f));
        } else if (c >= 0xd800 && c <= 0xdbff && i + 1 < str.length) {
            var c2 = str.charCodeAt(i + 1);
            if (c2 >= 0xdc00 && c2 <= 0xdfff) {
                var cp = 0x10000 + ((c - 0xd800) << 10) + (c2 - 0xdc00);
                out.push(0xf0 | (cp >> 18), 0x80 | ((cp >> 12) & 0x3f), 0x80 | ((cp >> 6) & 0x3f), 0x80 | (cp & 0x3f));
                i++;
                continue;
            }
            out.push(0xef, 0xbf, 0xbd);
        } else {
            out.push(0xe0 | (c >> 12), 0x80 | ((c >> 6) & 0x3f), 0x80 | (c & 0x3f));
        }
    }
    return new Uint8Array(out);
}

function utf8Decode(bytes) {
    var s = '';
    for (var i = 0; i < bytes.length; i++) {
        s += '%' + (bytes[i] < 16 ? '0' : '') + bytes[i].toString(16);
    }
    try { return decodeURIComponent(s); } catch (e) { return String.fromCharCode.apply(null, bytes); }
}

function bytesToHex(bytes) {
    var out = '';
    for (var i = 0; i < bytes.length; i++) out += (bytes[i] < 16 ? '0' : '') + bytes[i].toString(16);
    return out;
}

function hexToBytes(hex) {
    var out = new Uint8Array(hex.length / 2);
    for (var i = 0; i < out.length; i++) out[i] = parseInt(hex.substr(i * 2, 2), 16);
    return out;
}

function dataToText(data) {
    if (typeof data === 'string') return data;
    if (typeof TextDecoder !== 'undefined') {
        try { return new TextDecoder('utf-8').decode(data); } catch (e) {}
    }
    if (data && typeof data.length === 'number') return utf8Decode(data);
    return String(data);
}

/* ------------------------------------------------------------------ */
/* SHA-256 (pure JS; JavaScriptCore has no WebCrypto)                 */
/* ------------------------------------------------------------------ */

var SHA256_K = [
    0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
    0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
    0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
    0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
    0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
    0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
    0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
    0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2
];

function rotr(v, n) { return (v >>> n) | (v << (32 - n)); }

function sha256Bytes(msg) {
    var len = msg.length;
    var paddedLen = (((len + 8) >> 6) + 1) << 6;
    var p = new Uint8Array(paddedLen);
    p.set(msg);
    p[len] = 0x80;

    var bitLen = len * 8;
    var hi = Math.floor(bitLen / 4294967296);
    var lo = bitLen >>> 0;
    p[paddedLen - 8] = (hi >>> 24) & 255;
    p[paddedLen - 7] = (hi >>> 16) & 255;
    p[paddedLen - 6] = (hi >>> 8) & 255;
    p[paddedLen - 5] = hi & 255;
    p[paddedLen - 4] = (lo >>> 24) & 255;
    p[paddedLen - 3] = (lo >>> 16) & 255;
    p[paddedLen - 2] = (lo >>> 8) & 255;
    p[paddedLen - 1] = lo & 255;

    var H = [0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19];
    var W = new Array(64);

    for (var off = 0; off < paddedLen; off += 64) {
        for (var i = 0; i < 16; i++) {
            W[i] = ((p[off + i * 4] << 24) | (p[off + i * 4 + 1] << 16) | (p[off + i * 4 + 2] << 8) | p[off + i * 4 + 3]) >>> 0;
        }
        for (i = 16; i < 64; i++) {
            var w15 = W[i - 15], w2 = W[i - 2];
            var s0 = (rotr(w15, 7) ^ rotr(w15, 18) ^ (w15 >>> 3)) >>> 0;
            var s1 = (rotr(w2, 17) ^ rotr(w2, 19) ^ (w2 >>> 10)) >>> 0;
            W[i] = (W[i - 16] + s0 + W[i - 7] + s1) >>> 0;
        }

        var a = H[0], b = H[1], c = H[2], d = H[3], e = H[4], f = H[5], g = H[6], h = H[7];
        for (i = 0; i < 64; i++) {
            var S1 = (rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25)) >>> 0;
            var ch = ((e & f) ^ ((~e) & g)) >>> 0;
            var temp1 = (h + S1 + ch + SHA256_K[i] + W[i]) >>> 0;
            var S0 = (rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22)) >>> 0;
            var maj = ((a & b) ^ (a & c) ^ (b & c)) >>> 0;
            var temp2 = (S0 + maj) >>> 0;

            h = g; g = f; f = e; e = (d + temp1) >>> 0;
            d = c; c = b; b = a; a = (temp1 + temp2) >>> 0;
        }
        H[0] = (H[0] + a) >>> 0; H[1] = (H[1] + b) >>> 0; H[2] = (H[2] + c) >>> 0; H[3] = (H[3] + d) >>> 0;
        H[4] = (H[4] + e) >>> 0; H[5] = (H[5] + f) >>> 0; H[6] = (H[6] + g) >>> 0; H[7] = (H[7] + h) >>> 0;
    }

    var out = new Uint8Array(32);
    for (i = 0; i < 8; i++) {
        out[i * 4] = (H[i] >>> 24) & 255;
        out[i * 4 + 1] = (H[i] >>> 16) & 255;
        out[i * 4 + 2] = (H[i] >>> 8) & 255;
        out[i * 4 + 3] = H[i] & 255;
    }
    return out;
}

function sha256Hex(text) { return bytesToHex(sha256Bytes(utf8Encode(text))); }

function hmacSha256Hex(message, key) {
    var k = utf8Encode(key);
    if (k.length > 64) k = sha256Bytes(k);
    var pad = new Uint8Array(64);
    var i, ipad = new Uint8Array(64), opad = new Uint8Array(64);
    for (i = 0; i < 64; i++) { pad[i] = k[i] || 0; ipad[i] = pad[i] ^ 0x36; opad[i] = pad[i] ^ 0x5c; }
    var inner = new Uint8Array(64 + message.length);
    inner.set(ipad); inner.set(utf8Encode(message), 64);
    var innerHash = sha256Bytes(inner);
    var outer = new Uint8Array(64 + 32);
    outer.set(opad); outer.set(innerHash, 64);
    return bytesToHex(sha256Bytes(outer));
}

/* ------------------------------------------------------------------ */
/* HTTP helper ($httpClient)                                           */
/* ------------------------------------------------------------------ */

function httpRequest(opts) {
    return new Promise(function (resolve) {
        var settled = false;
        var totalTimeout = (opts.timeout || CONFIG.timeoutMs) + 2000;
        var timer = setTimeout(function () {
            if (!settled) { settled = true; resolve({ ok: false, status: 0, error: 'timeout', data: '' }); }
        }, totalTimeout);

        function finish(result) {
            if (settled) return;
            settled = true;
            if (typeof clearTimeout === 'function') try { clearTimeout(timer); } catch (e) {}
            resolve(result);
        }

        var payload = {
            url: opts.url,
            timeout: opts.timeout || CONFIG.timeoutMs,
            headers: opts.headers || {}
        };
        if (opts.body !== undefined && opts.body !== null) payload.body = opts.body;
        if (opts.binary) payload['binary-mode'] = true;
        if (opts.node) payload.node = opts.node;
        else if (NODE_NAME) payload.node = NODE_NAME;

        try {
            var methodName = (opts.method || 'get').toLowerCase();
            var httpMethod = $httpClient[methodName];
            if (typeof httpMethod !== 'function') throw new Error('不支持的请求方法: ' + methodName);
            httpMethod.call($httpClient, payload, function (error, response, data) {
                if (error) { finish({ ok: false, status: 0, error: String(error), data: '' }); return; }
                finish({
                    ok: true,
                    status: (response && response.status) || 0,
                    headers: (response && response.headers) || {},
                    data: data
                });
            });
        } catch (e) {
            finish({ ok: false, status: 0, error: (e && e.message) || String(e), data: '' });
        }
    });
}

function getJson(url, headers, node) {
    var opts = { url: url, headers: headers || {} };
    if (node) opts.node = node;
    return httpRequest(opts).then(function (r) {
        if (r.status < 200 || r.status >= 300) throw new Error('HTTP ' + r.status);
        return JSON.parse(dataToText(r.data));
    });
}

/* ------------------------------------------------------------------ */
/* Source 1: CleanIP — SSR HTML + v2 JSON API fallback                 */
/* ------------------------------------------------------------------ */

function cleanipResult(score, grade, ipType, url) {
    return {
        key: 'cleanip', name: 'CleanIP', ok: true, url: url, purity: score,
        scoreText: score + '/100' + (grade ? ' · ' + grade : ''),
        detail: (ipType ? 'IP 类型 ' + ipType : '') || 'CleanIP 纯净度评分'
    };
}

// CleanIP 对新 IP 的 SSR 页面只返回「系统打分中」占位（没有 data-score）。
// 页面前端随后走 /api/v2/challenge -> /api/v2/token（SHA-256 PoW）-> /api/v2/{ip}
// 取 assessment。这里复刻同一流程。
function solveCleanipNonce(seed, difficulty) {
    var d = Number(difficulty) || 0;
    var prefix = '';
    for (var i = 0; i < d; i++) prefix += '0';
    for (var n = 0; n < 5000000; n++) {
        if (sha256Hex(seed + ':' + n).indexOf(prefix) === 0) return String(n);
    }
    throw new Error('CleanIP PoW 无解');
}

function fetchCleanipApi(ip) {
    var baseHeaders = { 'User-Agent': UA, 'Accept': 'application/json', 'Referer': 'https://cleanip.io/' };
    return httpRequest({ url: 'https://cleanip.io/api/v2/challenge', headers: baseHeaders }).then(function (r) {
        if (r.status !== 200) throw new Error('challenge HTTP ' + r.status);
        var c = JSON.parse(dataToText(r.data));
        if (!c.ok || !c.seed) throw new Error('challenge 响应异常');
        var nonce = solveCleanipNonce(c.seed, c.difficulty);
        var tokenHeaders = { 'User-Agent': UA, 'Accept': 'application/json', 'Referer': 'https://cleanip.io/', 'Content-Type': 'application/json' };
        return httpRequest({
            url: 'https://cleanip.io/api/v2/token',
            method: 'post',
            headers: tokenHeaders,
            body: JSON.stringify({ seed: c.seed, nonce: nonce })
        });
    }).then(function (r) {
        if (r.status !== 200) throw new Error('token HTTP ' + r.status);
        var tk = JSON.parse(dataToText(r.data));
        if (!tk.ok || !tk.token) throw new Error('token 响应异常');
        return httpRequest({
            url: 'https://cleanip.io/api/v2/' + encodeURIComponent(ip),
            headers: {
                'User-Agent': UA, 'Accept': 'application/json', 'Referer': 'https://cleanip.io/' + encodeURIComponent(ip),
                'x-anti-bot-token': tk.token
            }
        });
    }).then(function (r) {
        if (r.status !== 200) throw new Error('report HTTP ' + r.status);
        var j = JSON.parse(dataToText(r.data));
        var a = j.assessment || {};
        var score = Number(a.score);
        if (!j.ok || a.score === null || a.score === undefined || !isFinite(score)) throw new Error('无 assessment.score');
        return cleanipResult(score, a.grade || '', a.ip_type || '', 'https://cleanip.io/' + encodeURIComponent(ip));
    });
}

function fetchCleanip(ip) {
    var url = 'https://cleanip.io/' + encodeURIComponent(ip);
    var htmlPromise = httpRequest({
        url: url,
        headers: { 'User-Agent': UA, 'Accept': 'text/html,application/xhtml+xml' }
    }).then(function (r) {
        if (r.status < 200 || r.status >= 300) return null;
        var html = dataToText(r.data);
        var m = html.match(/data-score="(\d+)"/);
        if (!m) return null;  // 「系统打分中」的新 IP：转 API 流程
        var score = Number(m[1]);
        var mt = html.match(/data-ip-type="([^"]*)"/);
        var ipType = mt ? mt[1] : '';
        var gradeMatch = html.match(/IP\s*纯净度评分\s*\d+\s*\/\s*100\s*,\s*([A-Za-z+]+)/);
        var grade = gradeMatch ? gradeMatch[1] : '';
        return cleanipResult(score, grade, ipType, url);
    }).catch(function () { return null; });
    return htmlPromise.then(function (res) { return res || fetchCleanipApi(ip); });
}

/* ------------------------------------------------------------------ */
/* Source 2: CheckMyIP — official JSON endpoint                        */
/* ------------------------------------------------------------------ */

var LEVEL_CN = { low: '低', moderate: '中等', medium: '中等', high: '高', critical: '极高' };

function levelCn(level) { return LEVEL_CN[String(level || '').toLowerCase()] || String(level || ''); }

function fetchCheckmyip(ip) {
    var url = 'https://checkmyip.com/json?ip=' + encodeURIComponent(ip);
    return getJson(url, { 'User-Agent': UA, 'Accept': 'application/json' }).then(function (j) {
        var risk = j.risk || {};
        var score = Number(risk.score);
        if (!isFinite(score)) throw new Error('无 risk.score');
        var cons = (j.geo && j.geo.consensus) || {};
        var net = j.network || {};
        var bits = [];
        if (risk.is_datacenter) bits.push('数据中心');
        if (risk.is_proxy) bits.push('代理');
        if (risk.is_vpn) bits.push('VPN');
        if (risk.is_tor) bits.push('Tor');
        if (risk.blacklist_hits) bits.push('黑名单 ' + risk.blacklist_hits + '/' + (risk.blacklists_checked || '?'));
        return {
            key: 'checkmyip', name: 'CheckMyIP', ok: true, url: url,
            purity: Math.max(0, 100 - score),
            scoreText: '风险 ' + score + '/100 · ' + levelCn(risk.level),
            detail: bits.join(' · ') || '未标记',
            geoText: [cons.country_name || cons.country || '', cons.region || '', cons.city || ''].filter(Boolean).join(' · '),
            geoCountryName: cons.country_name || cons.country || '',
            geoCode: String(cons.country || '').toUpperCase(),
            registryCountry: String(net.registry_country || '').toUpperCase(),
            registryRir: String(net.rir || '').toUpperCase(),
            riskReasons: risk.reasons || [],
            riskFactors: risk.factors || []
        };
    });
}

/* ------------------------------------------------------------------ */
/* Source 3: cdnping — official JSON API /json/{ip}                    */
/* ------------------------------------------------------------------ */

function fetchCdnping(ip) {
    var url = 'https://cdnping.org/json/' + encodeURIComponent(ip);
    return getJson(url, { 'User-Agent': UA, 'Accept': 'application/json' }).then(function (j) {
        var q = Number(j.quality);
        if (!isFinite(q)) throw new Error('无 quality');
        var typeMap = { hosting: '机房', isp: '宽带', mobile: '移动', tor: 'Tor', unknown: '未知' };
        var bits = [];
        if (j.type) bits.push(typeMap[j.type] || j.type);
        if (j.native === 'native') bits.push('原生');
        else if (j.native === 'broadcast') bits.push('非原生');
        if (j.flags && j.flags.proxy) bits.push('代理');
        if (j.flags && j.flags.tor) bits.push('Tor');
        return {
            key: 'cdnping', name: 'cdnping', ok: true, url: url, purity: q,
            scoreText: '纯净度 ' + q + '/100',
            detail: bits.join(' · ') || '—'
        };
    });
}

/* ------------------------------------------------------------------ */
/* Source 4: IPPure — signed API (x-k / x-t anti-bot handshake)       */
/* ------------------------------------------------------------------ */

var IPPURE_ORIGIN = 'https://api.123169.xyz';
var ippureAuth = { xk: '', serverTime: 0, localTime: 0 };

function ippureHeaders(extra) {
    var h = {
        'User-Agent': UA,
        'Accept': 'application/json, text/plain, */*',
        'Origin': 'https://ippure.com',
        'Referer': 'https://ippure.com/'
    };
    for (var k in (extra || {})) h[k] = extra[k];
    return h;
}

/**
 * IPPure request with the site's own anti-bot 签名:
 *   上一个响应头 x-k = HMAC 密钥
 *   上一个响应头 x-t = 服务器时间(ms)
 *   请求头 x-t = `${ts}-${HMAC_SHA256(key=x-k, msg='GET-<url>--<ts>')}`
 * 第一次不带签名请求也会返回一组 x-k/x-t 作为握手。
 */
function ippureGet(path, attempt) {
    attempt = attempt || 0;
    var url = IPPURE_ORIGIN + path;
    var headers = ippureHeaders({});
    if (ippureAuth.xk) {
        var ts = Date.now() - ippureAuth.localTime + ippureAuth.serverTime;
        if (!ippureAuth.serverTime) ts = Date.now();
        headers['x-k'] = ippureAuth.xk;
        headers['x-t'] = ts + '-' + hmacSha256Hex('GET-' + url + '--' + ts, ippureAuth.xk);
    }
    return httpRequest({ url: url, headers: headers }).then(function (r) {
        var hk = getHeader(r.headers, 'x-k');
        var ht = getHeader(r.headers, 'x-t');
        if (hk) ippureAuth.xk = hk;
        if (ht) { ippureAuth.serverTime = parseInt(ht, 10) || 0; ippureAuth.localTime = Date.now(); }
        if (r.status !== 200) throw new Error('HTTP ' + r.status);
        var j;
        try { j = JSON.parse(dataToText(r.data)); } catch (e) { j = null; }
        if (j && j.ok === true) return j;
        if (attempt < 4) {
            return new Promise(function (res) { setTimeout(res, 150); }).then(function () { return ippureGet(path, attempt + 1); });
        }
        throw new Error('IPPure 签名校验未通过: ' + dataToText(r.data).slice(0, 120));
    });
}

function fetchIppure(ip) {
    return ippureGet('/api/info/ip-basic/' + encodeURIComponent(ip)).then(function (basic) {
        return ippureGet('/api/info/ip-risk/' + encodeURIComponent(ip)).then(function (risk) {
            var score = Number(risk.data && risk.data.risk_score);
            if (!isFinite(score)) throw new Error('无 risk_score');
            var label = score < 15 ? '极度纯净' : score < 25 ? '纯净' : score < 40 ? '中性' : score < 50 ? '轻度风险' : score < 70 ? '中度风险' : '极度风险';
            var typ = basic.data && basic.data.asn && basic.data.asn.type ? basic.data.asn.type : '';
            var ptype = typ === 'hosting' ? '机房 IP' : typ === 'isp' ? '家庭宽带' : (typ || '');
            return {
                key: 'ippure', name: 'IPPure', ok: true,
                url: 'https://ippure.com/?ip=' + encodeURIComponent(ip),
                purity: Math.max(0, 100 - score),
                scoreText: '系数 ' + score + '% · ' + label,
                detail: ptype ? 'IP 属性：' + ptype : 'IPPure 系数'
            };
        });
    });
}

/* ------------------------------------------------------------------ */
/* Source 5: Net.Coffee — JSON API /api/ipv2/lookup/{ip}               */
/* ------------------------------------------------------------------ */

function fetchIpnetcoffee(ip) {
    var url = 'https://ip.net.coffee/api/ipv2/lookup/' + encodeURIComponent(ip);
    return getJson(url, { 'User-Agent': UA, 'Accept': 'application/json' }).then(function (j) {
        var score = Number(j.trust_score);
        if (!isFinite(score)) throw new Error('无 trust_score');
        var bits = [];
        if (j.is_datacenter) bits.push('机房');
        else if (j.isResidential) bits.push('住宅');
        if (j.is_vpn) bits.push('VPN');
        if (j.is_proxy) bits.push('代理');
        return {
            key: 'netcoffee', name: 'Net.Coffee', ok: true, url: 'https://ip.net.coffee/ip/' + encodeURIComponent(ip),
            purity: score,
            scoreText: '信任评分 ' + score + '/100',
            detail: bits.join(' · ') || (j.asOrganization || '—')
        };
    });
}

/* ------------------------------------------------------------------ */
/* Source 6: ping123.app — JSON API /api/lookup?q={ip}                 */
/* ------------------------------------------------------------------ */

function fetchPing123(ip, node) {
    var url = 'https://ping123.app/api/lookup?q=' + encodeURIComponent(ip);
    return getJson(url, { 'User-Agent': UA, 'Accept': 'application/json' }, node).then(function (j) {
        var risk = j.risk || {};
        var score = Number(risk.score);
        if (!isFinite(score)) throw new Error('无 risk.score');
        var bits = [];
        if (j.flags && j.flags.hosting) bits.push('机房');
        if (j.flags && j.flags.proxy) bits.push('代理');
        if (j.flags && j.flags.vpn) bits.push('VPN');
        if (j.flags && j.flags.tor) bits.push('Tor');
        return {
            key: 'ping123', name: 'ping123', ok: true, url: url,
            purity: Math.max(0, 100 - score),
            scoreText: '风险 ' + score + '/100 · ' + levelCn(risk.level),
            detail: bits.join(' · ') || (j.type || '—'),
            apps: j.apps || {},
            country: j.country || '', countryCode: j.countryCode || '', region: j.region || '', city: j.city || '', isp: j.isp || '', org: j.org || ''
        };
    });
}

/* ------------------------------------------------------------------ */
/* Source 7: IPFinal — PoW + AES-256-GCM encrypted report             */
/* ------------------------------------------------------------------ */

function leadingZeroBits(hex, difficulty) {
    var full = Math.floor(difficulty / 4);
    for (var i = 0; i < full; i++) if (hex.charAt(i) !== '0') return false;
    var rem = difficulty % 4;
    if (rem > 0) return parseInt(hex.charAt(full), 16) < (1 << (4 - rem));
    return true;
}

function solveIpfinalPow(challenge, difficulty) {
    for (var n = 0; n < 2000000; n++) {
        var h = bytesToHex(sha256Bytes(utf8Encode(challenge + ':' + n)));
        if (leadingZeroBits(h, difficulty)) return String(n);
    }
    throw new Error('IPFinal PoW 无解');
}

function fetchIpfinal(ip) {
    var base = 'https://api.ipfinal.com/api';
    var h = { 'x-client': 'ip-risk-client', 'Origin': 'https://ipfinal.com', 'Referer': 'https://ipfinal.com/' };
    var challenge = '';
    return httpRequest({ url: base + '/pow', headers: h }).then(function (r) {
        if (r.status !== 200) throw new Error('pow HTTP ' + r.status);
        var j = JSON.parse(dataToText(r.data));
        if (!j.ok || !j.data) throw new Error('pow 响应异常');
        challenge = j.data.challenge;
        var nonce = solveIpfinalPow(challenge, Number(j.data.difficulty) || 0);
        var hh = {};
        for (var k in h) hh[k] = h[k];
        hh['x-pow-challenge'] = challenge;
        hh['x-pow-nonce'] = nonce;
        return httpRequest({ url: base + '/report/' + encodeURIComponent(ip), headers: hh, binary: true });
    }).then(function (r) {
        if (r.status !== 200) throw new Error('report HTTP ' + r.status);
        var ct = getHeader(r.headers, 'content-type');
        var text;
        if (ct.indexOf('application/x-ipf-enc') !== -1) {
            if (typeof $crypto === 'undefined' || !$crypto || !$crypto.aes || !$crypto.aes.decrypt) {
                throw new Error('需要 Loon 3.5.1 Build 988+（$crypto.aes）');
            }
            var buf = r.data;
            if (typeof ArrayBuffer !== 'undefined' && buf instanceof ArrayBuffer) buf = new Uint8Array(buf);
            if (typeof buf === 'string') {
                // 万一 Loon 把 binary-mode 的响应当成字符串（latin-1），按字节重建
                var arr = new Uint8Array(buf.length);
                for (var i = 0; i < buf.length; i++) arr[i] = buf.charCodeAt(i) & 255;
                buf = arr;
            }
            var iv = buf.slice(0, 12);
            var tag = buf.slice(buf.length - 16);
            var cipher = buf.slice(12, buf.length - 16);
            var key = sha256Bytes(utf8Encode('aes:' + challenge));
            var plain = $crypto.aes.decrypt(cipher, { mode: 'gcm', key: key, iv: iv, tag: tag });
            text = utf8Decode(plain);
        } else {
            text = dataToText(r.data);
        }
        var j = JSON.parse(text);
        var data = j.data || j;
        var sc = data.score || {};
        var total = Number(sc.total);
        if (!isFinite(total)) throw new Error('无 score.total');
        var details = [];
        if (data.isNative) details.push('原生 IP');
        if (data.ipType) details.push(data.ipType === 'hosting' ? '机房' : data.ipType === 'residential' ? '住宅' : data.ipType);
        var usageBySource = {};
        var usageVotes = data.usageVotes || [];
        for (var vi = 0; vi < usageVotes.length; vi++) usageBySource[usageVotes[vi].source] = usageVotes[vi].type;
        var dgeo = data.geo || {};
        return {
            key: 'ipfinal', name: 'IPFinal', ok: true,
            url: 'https://ipfinal.com/ip?q=' + encodeURIComponent(ip),
            purity: total,
            scoreText: '总分 ' + total + '/100' + (sc.level ? ' · ' + sc.level : ''),
            detail: details.join(' · ') || '—',
            geoCountry: dgeo.country || '', geoCountryCode: String(dgeo.countryCode || '').toUpperCase(),
            geoRegion: dgeo.region || '', geoCity: dgeo.city || '',
            isNative: !!data.isNative,
            scoreReasons: sc.reasons || [],
            scoreScenarios: sc.scenarios || [],
            usageBySource: usageBySource
        };
    });
}

/* ------------------------------------------------------------------ */
/* Auxiliary: IP2Location usage type, from its public demo page      */
/* ------------------------------------------------------------------ */

function fetchIp2locationType(ip) {
    var url = 'https://www.ip2location.com/demo/' + encodeURIComponent(ip);
    return httpRequest({
        url: url,
        headers: { 'User-Agent': UA, 'Accept': 'text/html,application/xhtml+xml' }
    }).then(function (r) {
        if (r.status < 200 || r.status >= 300) throw new Error('HTTP ' + r.status);
        var text = dataToText(r.data)
            .replace(/<script[\s\S]*?<\/script>/gi, ' ')
            .replace(/<style[\s\S]*?<\/style>/gi, ' ')
            .replace(/<[^>]+>/g, ' ')
            .replace(/&nbsp;/g, ' ')
            .replace(/&amp;/g, '&')
            .replace(/\s+/g, ' ');
        var m = text.match(/Usage Type\s*(\([A-Za-z0-9]+\)\s*[^]{0,80}?)\s+Address Type/i);
        if (!m) throw new Error('未找到 Usage Type');
        return m[1].trim();  // e.g. "(DCH) Data Center/Web Hosting/Transit"
    });
}

/* ------------------------------------------------------------------ */
/* Exit IP: auto-detect via IP echo (same node context)               */
/* ------------------------------------------------------------------ */

function validIp(ip) {
    return /^[0-9a-fA-F:.]+$/.test(ip) && (ip.indexOf('.') !== -1 || ip.indexOf(':') !== -1);
}

function validIpv4(ip) {
    var m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(ip);
    if (!m) return false;
    for (var i = 1; i <= 4; i++) if (Number(m[i]) > 255) return false;
    return true;
}

function resolveExitIp() {
    var candidates = [
        { url: 'https://api4.ipify.org?format=json', pick: function (j) { return j.ip; } },
        { url: 'https://api.ipify.org?format=json', pick: function (j) { return j.ip; } },
        { url: 'https://ping123.app/api/me', pick: function (j) { return j.ip; } },
        { url: 'https://cdnping.org/json', pick: function (j) { return j.ip; } }
    ];
    var i = 0;
    function next() {
        if (i >= candidates.length) return Promise.resolve('');
        var c = candidates[i++];
        return httpRequest({ url: c.url, headers: { 'User-Agent': UA, 'Accept': 'application/json' } }).then(function (r) {
            if (r.status < 200 || r.status >= 300) throw new Error('HTTP ' + r.status);
            var raw = dataToText(r.data).trim();
            var ip = '';
            try { ip = String(c.pick(JSON.parse(raw)) || '').trim(); } catch (e) {}
            if (!ip && /^[0-9.]+$/.test(raw)) ip = raw;   // api4.ipify.org 的 format=json 实际仍返回 text/plain
            // 只接受 IPv4 出口。双栈环境下 api.ipify.org / api/me 可能返回 IPv6（2409:…），
            // 这种地址多数站点评分不完整，直接跳过换下一个 echo，不把 IPv6 当结果。
            if (validIpv4(ip)) return ip;
            return next();
        }).catch(function () { return next(); });
    }
    return next();
}

/* ------------------------------------------------------------------ */
/* Report assembly                                                    */
/* ------------------------------------------------------------------ */

function esc(s) {
    return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

function maskIpForDisplay(ip) {
    ip = String(ip || '').trim();
    if (validIpv4(ip)) {
        var p = ip.split('.');
        return p[0] + '.**.**.' + p[3];
    }
    if (ip.indexOf(':') !== -1) {
        var seg = ip.split(':');
        if (seg.length >= 3) return seg[0] + ':****:****:' + seg[seg.length - 1];
        return '****:****';
    }
    return ip;
}

function showIp(ip) {
    return CONFIG.maskIP ? maskIpForDisplay(ip) : ip;
}

function showHostAddress(addr) {
    addr = String(addr || '');
    if (!CONFIG.maskIP) return addr;
    return addr.replace(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})(?=:|$)/, '$1.**.**.$4');
}

// 把任意报告文本里出现的完整 IPv4 / IPv6 地址统一替换为部分遮掩形式，
// 覆盖风险原因、补充信息、错误信息等所有可能出现 IP 的位置。
function maskSensitiveText(text) {
    if (!CONFIG.maskIP) return text;
    var s = String(text == null ? '' : text);
    s = s.replace(/\b(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})\b/g, function (m, a, b, c, d) {
        return a + '.**.**.' + d;
    });
    s = s.replace(/\b(?:[0-9a-fA-F]{1,4}:){3,7}[0-9a-fA-F]{1,4}\b/g, function (m) {
        return maskIpForDisplay(m);
    });
    s = s.replace(/\b(?:[0-9a-fA-F]{1,4}:){1,7}:(?:[0-9a-fA-F]{1,4}(?::[0-9a-fA-F]{1,4}){0,5})?\b/g, function (m) {
        return maskIpForDisplay(m);
    });
    return s;
}

function safeText(s) {
    return maskSensitiveText(String(s == null ? '' : s));
}

function buildExtraHtml(extra) {
    if (!extra) return '';
    var parts = '';
    if (extra.fields && extra.fields.length) {
        parts += '<div style="margin-top:12px;border:1px solid #e5e5ea;border-radius:12px;overflow:hidden">' +
            '<div style="padding:6px 10px;background:#f2f2f7;font-size:13px;font-weight:700;color:#3a3a3c">IP 补充信息</div>' +
            '<table style="width:100%;border-collapse:collapse">';
        for (var i = 0; i < extra.fields.length; i++) {
            parts += '<tr>' +
                '<td style="padding:5px 10px;font-size:12px;color:#6b7280;white-space:nowrap;vertical-align:top;border-top:1px solid #e5e5ea">' + esc(extra.fields[i].label) + '</td>' +
                '<td style="padding:5px 10px 5px 0;font-size:13px;font-weight:600;color:#1c1c1e;border-top:1px solid #e5e5ea">' + esc(safeText(extra.fields[i].value)) + '</td>' +
                '</tr>';
        }
        parts += '</table></div>';
    }
    if (extra.reasons && extra.reasons.length) {
        parts += '<div style="margin-top:10px">' +
            '<div style="font-size:14px;font-weight:700;color:#1c1c1e;margin:0 0 4px">IP 风险原因</div>';
        for (i = 0; i < extra.reasons.length; i++) {
            var rr = extra.reasons[i];
            var color = rr.tone === 'good' ? '#1f8f3c' : rr.tone === 'bad' ? '#c62828' : '#b26a00';
            var bg = rr.tone === 'good' ? '#ecfdf5' : rr.tone === 'bad' ? '#fef2f2' : '#fff7e6';
            var tag = rr.tone === 'good' ? '利好' : rr.tone === 'bad' ? '风险' : '⚠';
            parts += '<div style="margin-top:4px;padding:5px 8px;background:' + bg + ';border-left:3px solid ' + color + ';border-radius:4px;font-size:13px;line-height:1.45">' +
                '<span style="color:' + color + ';font-weight:700">' + tag + '</span>　' + esc(safeText(rr.text)) + '</div>';
        }
        parts += '</div>';
    }
    return parts;
}

function buildPlain(ip, node, results, avg, extra) {
    var lines = ['IP 纯净度检测 · ' + showIp(ip)];
    if (node) lines.push('节点：' + node);
    for (var i = 0; i < results.length; i++) {
        var r = results[i];
        lines.push((r.ok ? '[OK] ' : '[--] ') + r.name + '：' + (r.ok ? r.scoreText + (r.detail ? '（' + r.detail + '）' : '') : ('失败 - ' + r.error)));
    }
    if (extra && extra.fields && extra.fields.length) {
        lines.push('');
        lines.push('── IP 补充信息 ──');
        for (i = 0; i < extra.fields.length; i++) lines.push('  ' + extra.fields[i].label + '：' + extra.fields[i].value);
    }
    if (extra && extra.reasons && extra.reasons.length) {
        lines.push('');
        lines.push('── IP 风险原因 ──');
        for (i = 0; i < extra.reasons.length; i++) {
            var rr = extra.reasons[i];
            var mark = rr.tone === 'good' ? '✓ 利好：' : rr.tone === 'bad' ? '✕ 风险：' : '⚠ ';
            lines.push('  ' + mark + rr.text);
        }
    }
    if (avg !== null) lines.push('综合参考：' + avg + '/100（自算 100 分制均值，仅供参考）');
    return maskSensitiveText(lines.join('\n'));
}

function buildHtml(ip, node, results, avg, extra) {
    var rows = '';
    for (var i = 0; i < results.length; i++) {
        var r = results[i];
        var color = r.ok ? '#1f8f3c' : '#c62828';
        var nameCell = CONFIG.maskIP
            ? esc(r.name)
            : '<a href="' + esc(r.url) + '" style="color:#0a84ff;text-decoration:none">' + esc(r.name) + '</a>';
        rows += '<tr>' +
            '<td style="padding:7px 6px;border-bottom:1px solid #e5e5ea">' + nameCell + '</td>' +
            '<td style="padding:7px 6px;border-bottom:1px solid #e5e5ea;font-weight:600;color:' + color + '">' + (r.ok ? esc(safeText(r.scoreText)) : '失败') + '</td>' +
            '<td style="padding:7px 6px;border-bottom:1px solid #e5e5ea;color:#666">' + (r.ok ? esc(safeText(r.detail || '')) : esc(safeText(r.error || ''))) + '</td>' +
            '</tr>';
    }
    var head = '<h2 style="margin:0 0 4px;font-size:20px">IP 纯净度检测</h2>' +
        '<div style="color:#666;margin-bottom:10px">' + esc(showIp(ip)) + (node ? ' · 节点：' + esc(node) : '') + '</div>';
    var foot = avg !== null
        ? '<div style="margin-top:10px;font-size:15px"><b>综合参考：' + avg + '/100</b><span style="color:#888;font-size:12px">（各站换算 100 分制均值，仅供参考）</span></div>'
        : '<div style="margin-top:10px;color:#c62828">全部来源失败，请检查节点或稍后重试。</div>';
    var extraHtml = buildExtraHtml(extra);
    return '<div style="font-family:-apple-system,BlinkMacSystemFont,sans-serif;font-size:14px;line-height:1.5">' + head +
        '<table style="width:100%;border-collapse:collapse">' +
        '<tr style="text-align:left;color:#888"><th style="padding:0 6px">来源</th><th style="padding:0 6px">结果</th><th style="padding:0 6px">说明</th></tr>' +
        rows + '</table>' + extraHtml + foot +
        '<div style="margin-top:8px;color:#999;font-size:11px">' + esc('生成：' + new Date().toISOString().replace('T', ' ').replace('Z', ' UTC')) + '</div></div>';
}

/* ------------------------------------------------------------------ */
/* IP 解锁能力检测（generic 第二入口，$argument = "mode=unlock"）        */
/* ------------------------------------------------------------------ */

var UNLOCK_APP_NAMES = { chatgpt: 'ChatGPT', claude: 'Claude', gemini: 'Gemini', tiktok: 'TikTok' };
var UNLOCK_APP_ORDER = ['chatgpt', 'claude', 'gemini', 'tiktok'];
var UNLOCK_SHORTLIST = ['chatgpt', 'claude', 'gemini', 'copilot', 'grok', 'perplexity', 'netflix', 'disney', 'youtube', 'primevideo', 'tiktok', 'x'];
var UNLOCK_ICON_BASE = 'https://raw.githubusercontent.com/RikkaSaiko1/clash_config/8bc2372b1e36da2c1d62212887a8befe39e0b059/Loon/ip-purity-icons/';
var UNLOCK_ICON_FILES = { chatgpt: 'chatgpt.png', claude: 'claude.png', gemini: 'gemini.png', copilot: 'copilot.png', grok: 'grok.png', perplexity: 'perplexity.png', netflix: 'netflix.png', disney: 'disney.png', youtube: 'youtube.png', primevideo: 'primevideo.png', tiktok: 'tiktok.png', x: 'x.png' };
var UNLOCK_CAT_OVERRIDE = { youtube: 'video' };
var UNLOCK_CAT_LABELS = { ai: '🤖 AI 服务', video: '🎬 视频 / 流媒体', social: '💬 社交 / 平台' };
var UNLOCK_SERVICES = [{"id":"chatgpt","name":"ChatGPT","cat":"ai","only":"","allow":"AL DZ AF AX AD AO AG AR AM AW AU AT AZ BS BH BD BB BE BZ BM BJ BT BO BA BW BR BN BG BF BI CV KH CM CA KY CF TD CL CO KM CG CD CR CI HR CY CZ DK DJ DM DO EC EG SV GQ ER EE SZ ET FO FJ FI FR GF PF TF GA GM GE DE GH GR GD GL GT GP GN GW GY HT VA HN HU IS IN ID IQ IE IL IT JM JP JO KZ KE KI KW KG LA LV LB LS LR LY LI LT LU MG MW MY MV ML MT MH MQ MR MU YT MX FM MD MC MN ME MA MZ MM NA NR NP NL NC NZ NI NE NG MK NO OM PK PW PS PA PG PY PE PH PL PT QA RE RO RW BL SH KN LC MF PM VC WS SM ST SA SN RS SC SL SG SK SI SB SO ZA KR SS ES LK SR SE CH SD SJ TW TJ TZ TH TL TG TO TT TN TR TM TV UG UA AE GB US UY UZ VU VN WF YE ZM ZW","deny":"","trace":"","reach":"","hops":false,"netflix":false,"api":true},{"id":"claude","name":"Claude","cat":"ai","only":"","allow":"AL DZ AD AO AG AR AM AU AT AZ BS BH BD BB BE BZ BJ BT BO BA BW BR BN BG BF BI CV KH CM CA CF TD CL CO KM CG CD CR CI HR CY CZ DK DJ DM DO EC EG SV GQ ER EE SZ ET FJ FI FR GA GM GE DE GH GR GD GT GN GW GY HT HN HU IS IN ID IQ IE IL IT JM JP JO KZ KE KI KW KG LA LV LB LS LR LY LI LT LU MG MW MY MV ML MT MH MR MU MX FM MD MC MN ME MA MZ NA NR NP NL NZ NI NE NG MK NO OM PK PW PS PA PG PY PE PH PL PT QA RO RW KN LC VC WS SM ST SA SN RS SC SL SG SK SI SO SB ZA KR SS ES LK SD SR SE CH TW TJ TZ TH TL TG TO TT TN TR TM TV UG UA AE GB US UY UZ VU VA VN ZM ZW","deny":"","trace":"https://claude.ai/cdn-cgi/trace","reach":"","hops":false,"netflix":false,"api":false},{"id":"gemini","name":"Gemini","cat":"ai","only":"","allow":"AX AL DZ AS AD AO AI AQ AG AR AM AW AU AT AZ BH BD BB BE BZ BJ BM BT BO BA BW BR IO VG BN BG BF BI CV KH CM CA BQ KY CF TD CL CX CC CO KM CK CR CI HR CW CZ CD DK DJ DM DO EC EG SV GQ ER EE SZ ET FK FO FJ FI FR GF PF TF GA GE DE GH GI GR GL GD GP GU GT GG GN GW GY HT HM HN HK HU IS IN ID IQ IE IM IL IT JM JP JE JO KZ KE KI XK KW KG LA LV LB LS LR LY LI LT LU MO MG MW MY MV ML MT MH MQ MR MU YT MX FM MD MC MN ME MS MA MZ MM NA NR NP NL NC NZ NI NE NG NU NF MK MP NO OM PK PW PS PA PG PY PE PH PN PL PT PR QA CY CG RE RO RW BL SH KN LC MF PM VC WS SM ST SA SN RS SC SL SG SX SK SI SB SO ZA GS KR SS ES LK SD SR SJ SE CH TW TJ TZ TH BS GM TL TG TK TO TT TN TR TM TC TV VI UG UA AE GB US UM UY UZ VU VA VE VN WF EH YE ZM ZW","deny":"","trace":"","reach":"https://gemini.google.com/generate_204","hops":false,"netflix":false,"api":false},{"id":"copilot","name":"Copilot","cat":"ai","only":"","allow":"","deny":"CN RU BY CU IR KP SY","trace":"https://copilot.microsoft.com/cdn-cgi/trace","reach":"","hops":false,"netflix":false,"api":false},{"id":"grok","name":"Grok","cat":"ai","only":"","allow":"","deny":"CN CU IR KP SY","trace":"https://grok.com/cdn-cgi/trace","reach":"","hops":false,"netflix":false,"api":false},{"id":"perplexity","name":"Perplexity","cat":"ai","only":"","allow":"","deny":"CU IR KP SY","trace":"https://www.perplexity.ai/cdn-cgi/trace","reach":"","hops":false,"netflix":false,"api":false},{"id":"mistral","name":"Le Chat","cat":"ai","only":"","allow":"","deny":"CU IR KP SY","trace":"https://chat.mistral.ai/cdn-cgi/trace","reach":"","hops":false,"netflix":false,"api":false},{"id":"poe","name":"Poe","cat":"ai","only":"","allow":"","deny":"CN CU IR KP SY","trace":"https://poe.com/cdn-cgi/trace","reach":"","hops":false,"netflix":false,"api":false},{"id":"characterai","name":"Character.AI","cat":"ai","only":"","allow":"","deny":"CU IR KP SY","trace":"https://character.ai/cdn-cgi/trace","reach":"","hops":false,"netflix":false,"api":false},{"id":"netflix","name":"Netflix","cat":"video","only":"","allow":"","deny":"CN KP RU SY","trace":"","reach":"https://www.netflix.com/","hops":false,"netflix":true,"api":false},{"id":"disney","name":"Disney+","cat":"video","only":"","allow":"","deny":"","trace":"","reach":"https://www.disneyplus.com/robots.txt","hops":true,"netflix":false,"api":false},{"id":"crunchyroll","name":"Crunchyroll","cat":"video","only":"","allow":"","deny":"CN CU IR KP SY","trace":"https://www.crunchyroll.com/cdn-cgi/trace","reach":"","hops":false,"netflix":false,"api":false},{"id":"peacock","name":"Peacock","cat":"video","only":"US","allow":"","deny":"","trace":"","reach":"https://www.peacocktv.com/robots.txt","hops":true,"netflix":false,"api":false},{"id":"twitch","name":"Twitch","cat":"video","only":"","allow":"","deny":"CN","trace":"","reach":"https://www.twitch.tv/robots.txt","hops":false,"netflix":false,"api":false},{"id":"primevideo","name":"Prime Video","cat":"video","only":"","allow":"","deny":"CN RU BY CU IR KP SY","trace":"","reach":"https://www.primevideo.com/robots.txt","hops":false,"netflix":false,"api":false},{"id":"appletv","name":"Apple TV+","cat":"video","only":"","allow":"","deny":"CN RU BY CU IR KP SY","trace":"","reach":"https://tv.apple.com/robots.txt","hops":false,"netflix":false,"api":false},{"id":"max","name":"HBO Max","cat":"video","only":"","allow":"","deny":"","trace":"","reach":"https://www.hbomax.com/robots.txt","hops":false,"netflix":false,"api":false},{"id":"hulu","name":"Hulu","cat":"video","only":"US","allow":"","deny":"","trace":"","reach":"https://www.hulu.com/robots.txt","hops":false,"netflix":false,"api":false},{"id":"paramount","name":"Paramount+","cat":"video","only":"","allow":"","deny":"","trace":"","reach":"https://www.paramountplus.com/robots.txt","hops":true,"netflix":false,"api":false},{"id":"spotify","name":"Spotify","cat":"video","only":"","allow":"","deny":"CN RU BY CU IR KP SY","trace":"","reach":"https://open.spotify.com/robots.txt","hops":false,"netflix":false,"api":false},{"id":"tiktok","name":"TikTok","cat":"social","only":"","allow":"","deny":"IN AF CN KP IR","trace":"","reach":"https://www.tiktok.com/robots.txt","hops":false,"netflix":false,"api":false},{"id":"youtube","name":"YouTube","cat":"social","only":"","allow":"","deny":"CN KP IR TM","trace":"","reach":"https://www.youtube.com/generate_204","hops":false,"netflix":false,"api":false},{"id":"x","name":"X","cat":"social","only":"","allow":"","deny":"CN KP IR RU TM MM","trace":"https://x.com/cdn-cgi/trace","reach":"","hops":false,"netflix":false,"api":false},{"id":"instagram","name":"Instagram","cat":"social","only":"","allow":"","deny":"CN KP IR RU TM","trace":"","reach":"https://www.instagram.com/robots.txt","hops":false,"netflix":false,"api":false},{"id":"telegram","name":"Telegram","cat":"social","only":"","allow":"","deny":"CN IR KP","trace":"","reach":"https://telegram.org/robots.txt","hops":false,"netflix":false,"api":false},{"id":"whatsapp","name":"WhatsApp","cat":"social","only":"","allow":"","deny":"CN KP","trace":"","reach":"https://web.whatsapp.com/robots.txt","hops":false,"netflix":false,"api":false},{"id":"discord","name":"Discord","cat":"social","only":"","allow":"","deny":"CN RU TR","trace":"","reach":"https://discord.com/robots.txt","hops":false,"netflix":false,"api":false},{"id":"reddit","name":"Reddit","cat":"social","only":"","allow":"","deny":"CN","trace":"","reach":"https://www.reddit.com/robots.txt","hops":false,"netflix":false,"api":false},{"id":"facebook","name":"Facebook","cat":"social","only":"","allow":"","deny":"CN KP IR RU TM MM","trace":"","reach":"https://www.facebook.com/","hops":false,"netflix":false,"api":false},{"id":"google","name":"Google","cat":"social","only":"","allow":"","deny":"CN KP","trace":"","reach":"https://www.google.com/generate_204","hops":false,"netflix":false,"api":false},{"id":"wikipedia","name":"Wikipedia","cat":"social","only":"","allow":"","deny":"CN","trace":"","reach":"https://www.wikipedia.org/robots.txt","hops":false,"netflix":false,"api":false}];

function unlockHas(cc, list) {
    return (' ' + String(list || '').toUpperCase() + ' ').indexOf(' ' + String(cc || '').toUpperCase() + ' ') !== -1;
}

function unlockCountryVerdict(s, cc) {
    if (!cc) return null;
    cc = String(cc).toUpperCase();
    if (s.only) return cc === String(s.only).toUpperCase();
    if (s.allow) return unlockHas(cc, s.allow);
    if (s.deny) return !unlockHas(cc, s.deny);
    return null;
}

function parseUnlockTrace(text) {
    var m = /(?:^|\n)loc=([A-Za-z]{2})/.exec(String(text || ''));
    return m ? m[1].toUpperCase() : '';
}

function fetchUnlockTraceMap() {
    var list = [];
    for (var i = 0; i < UNLOCK_SERVICES.length; i++) {
        if (UNLOCK_SHORTLIST.indexOf(UNLOCK_SERVICES[i].id) === -1) continue;
        if (UNLOCK_SERVICES[i].trace && UNLOCK_APP_ORDER.indexOf(UNLOCK_SERVICES[i].id) === -1) list.push(UNLOCK_SERVICES[i]);
    }
    var traceMap = {};
    var idx = 0;
    return new Promise(function (resolve) {
        function next() {
            if (idx >= list.length) { resolve(traceMap); return; }
            var s = list[idx++];
            httpRequest({ url: s.trace, headers: { 'User-Agent': UA }, timeout: Math.min(CONFIG.timeoutMs, 8000) }).then(function (r) {
                try {
                    if (r.status === 200) {
                        var cc = parseUnlockTrace(dataToText(r.data));
                        if (cc) traceMap[s.id] = cc;
                    }
                } catch (e) {}
                next();
            }).catch(function () { next(); });
        }
        next();
    });
}

function buildUnlockRows(pingRes, ipfRes, traceMap) {
    var rows = [];
    var cc = String((ipfRes && ipfRes.geoCountryCode) || '').toUpperCase();
    var apps = (pingRes && pingRes.apps) || {};
    for (var i = 0; i < UNLOCK_SERVICES.length; i++) {
        var s = UNLOCK_SERVICES[i];
        if (UNLOCK_SHORTLIST.indexOf(s.id) === -1) continue;
        var a = apps[s.id];
        var status = 'reach', how = '地区';
        if (a && typeof a.supported === 'boolean') {
            status = a.supported ? 'ok' : 'no';
            how = 'ping123';
        } else if (s.trace && traceMap && traceMap[s.id]) {
            var tv = unlockCountryVerdict(s, traceMap[s.id]);
            status = tv === true ? 'ok' : tv === false ? 'no' : 'reach';
            how = 'trace ' + traceMap[s.id];
        } else {
            var cv = unlockCountryVerdict(s, cc);
            status = cv === true ? 'ok' : cv === false ? 'no' : 'reach';
            how = '地区';
        }
        rows.push({ id: s.id, name: s.name, cat: UNLOCK_CAT_OVERRIDE[s.id] || s.cat, status: status, how: how, icon: UNLOCK_ICON_FILES[s.id] || '' });
    }
    return rows;
}

function unlockGlyph(status) {
    return status === 'ok' ? '✓' : status === 'no' ? '✕' : '?';
}

function unlockStatusText(status) {
    return status === 'ok' ? '✓ 可用' : status === 'no' ? '✕ 不可用' : '? 待确认';
}

function unlockStatusColor(status) {
    return status === 'ok' ? '#1f8f3c' : status === 'no' ? '#c62828' : '#8e8e93';
}

function buildUnlockPlain(ip, node, pingRes, ipfRes, traceMap) {
    var rows = buildUnlockRows(pingRes, ipfRes, traceMap);
    var counts = { ok: 0, no: 0, reach: 0 };
    for (var i = 0; i < rows.length; i++) counts[rows[i].status]++;
    var lines = ['IP 解锁能力检测', '', 'IP：' + showIp(ip)];
    if (node) lines.push('节点：' + node);
    lines.push('', '✓ ' + counts.ok + ' 可用 · ✕ ' + counts.no + ' 不可用 · ? ' + counts.reach + ' 待确认');
    var cats = [['ai', 'AI 服务'], ['video', '视频 / 流媒体'], ['social', '社交 / 平台']];
    for (var c = 0; c < cats.length; c++) {
        lines.push('', cats[c][1]);
        for (i = 0; i < rows.length; i++) if (rows[i].cat === cats[c][0]) lines.push('  ' + rows[i].name + ' ' + unlockGlyph(rows[i].status));
    }
    return maskSensitiveText(lines.join('\n'));
}

function buildUnlockHtml(ip, node, pingRes, ipfRes, traceMap) {
    var rows = buildUnlockRows(pingRes, ipfRes, traceMap);
    var counts = { ok: 0, no: 0, reach: 0 };
    for (var i = 0; i < rows.length; i++) counts[rows[i].status]++;
    var out = '<div style="font-family:-apple-system,BlinkMacSystemFont,sans-serif;font-size:15px;line-height:1.55;color:#1c1c1e">' +
        '<div style="font-size:22px;font-weight:700">IP 解锁能力检测</div>' +
        '<div style="margin-top:12px"><b>IP：</b>' + esc(showIp(ip)) + '</div>' +
        (node ? '<div><b>节点：</b>' + esc(node) + '</div>' : '') +
        '<div style="margin-top:4px;font-size:13px"><span style="color:#1f8f3c">✓ ' + counts.ok + ' 可用</span> · <span style="color:#c62828">✕ ' + counts.no + ' 不可用</span> · <span style="color:#8e8e93">? ' + counts.reach + ' 待确认</span></div>';

    var cats = [['ai', 'AI 服务'], ['video', '视频 / 流媒体'], ['social', '社交 / 平台']];
    for (var c = 0; c < cats.length; c++) {
        var arr = [];
        for (i = 0; i < rows.length; i++) if (rows[i].cat === cats[c][0]) arr.push(rows[i]);
        out += '<div style="margin-top:14px;font-size:15px;font-weight:700">' + cats[c][1] + '</div>' +
            '<table style="width:100%;border-collapse:collapse;font-size:15px">';
        for (i = 0; i < arr.length; i++) {
            var r = arr[i];
            var img = r.icon ? '<img src="' + UNLOCK_ICON_BASE + r.icon + '" width="18" height="18" style="vertical-align:middle"> ' : '';
            out += '<tr><td style="padding:3px 0">' + img + esc(safeText(r.name)) + '</td>' +
                '<td style="padding:3px 0;text-align:right;font-size:13px;color:' + unlockStatusColor(r.status) + '">' + unlockStatusText(r.status) + '</td></tr>';
        }
        out += '</table>';
    }
    return out + '</div>';
}

function mainUnlock() {
    var ipPromise = CONFIG.targetIP ? Promise.resolve(CONFIG.targetIP) : resolveExitIp();
    return ipPromise.then(function (ip) {
        ip = String(ip || '').trim();
        if (!validIp(ip)) throw new Error('未获取到有效的出口 IP：' + (ip || 'empty'));
        return fetchPing123(ip).catch(function (e) {
            return sourceFail('ping123', 'ping123', 'https://ping123.app/?q=' + encodeURIComponent(ip), e);
        }).then(function (pingRes) {
            return fetchIpfinal(ip).catch(function (e) {
                return sourceFail('ipfinal', 'IPFinal', 'https://ipfinal.com/ip?q=' + encodeURIComponent(ip), e);
            }).then(function (ipfRes) {
                return fetchUnlockTraceMap().then(function (traceMap) {
                    var plain = buildUnlockPlain(ip, NODE_NAME, pingRes, ipfRes, traceMap);
                    var html = buildUnlockHtml(ip, NODE_NAME, pingRes, ipfRes, traceMap);
                    try {
                        if (typeof $notification !== 'undefined' && $notification && $notification.post) {
                            $notification.post('IP 解锁能力检测 · ' + showIp(ip), NODE_NAME ? '节点：' + NODE_NAME : '', plain, { clipboard: plain });
                        }
                    } catch (e) {}
                    var out = { title: '\u200b', content: plain, htmlMessage: html };
                    dbg(plain);
                    $done(out);
                    return out;
                });
            });
        });
    }).catch(function (e) {
        var msg = maskSensitiveText('IP 解锁能力检测失败：' + ((e && e.message) || e));
        console.log('[IP-Purity] ' + msg);
        $done({ content: msg });
    });
}

/* ------------------------------------------------------------------ */
/* 入口落地查询（generic 第三入口，$argument = "mode=route"）           */
/* ------------------------------------------------------------------ */

function parseEchoIpText(raw) {
    raw = String(raw || '').trim();
    if (!raw) return '';
    try {
        var j = JSON.parse(raw);
        var v = String((j && j.ip) || '').trim();
        if (validIpv4(v)) return v;
    } catch (e) {}
    if (validIpv4(raw)) return raw;
    return '';
}

function routeEntryInfo() {
    var ni = NODE_INFO || {};
    return {
        address: String(ni.address || ni.host || ni.server || ''),
        port: ni.port === undefined || ni.port === null ? '' : String(ni.port),
        type: String(ni.type || ''),
        tls: ni.tls === 1 || ni.tls === true || ni.tls === '1',
        name: String(ni.name || NODE_NAME || '')
    };
}

function resolveDirectIp() {
    var urls = ['https://api4.ipify.org?format=json', 'https://api.ipify.org?format=json', 'https://ping123.app/api/me', 'https://cdnping.org/json'];
    var i = 0;
    function next() {
        if (i >= urls.length) return Promise.resolve('');
        return httpRequest({ url: urls[i++], headers: { 'User-Agent': UA, 'Accept': 'application/json' }, timeout: 6000, node: 'DIRECT' }).then(function (r) {
            if (r.status >= 200 && r.status < 300) {
                var ip = parseEchoIpText(dataToText(r.data));
                if (ip) return ip;
            }
            return next();
        }).catch(function () { return next(); });
    }
    return next();
}

function routeIpMeta(ip) {
    var m = { cc: '', asn: '', org: '' };
    if (!ip) return m;
    try { if (typeof $utils !== 'undefined' && $utils.geoip) m.cc = String($utils.geoip(ip) || ''); } catch (e) {}
    try { if (typeof $utils !== 'undefined' && $utils.ipasn) m.asn = String($utils.ipasn(ip) || ''); } catch (e) {}
    try { if (typeof $utils !== 'undefined' && $utils.ipaso) m.org = String($utils.ipaso(ip) || ''); } catch (e) {}
    if (/^\d+$/.test(m.asn)) m.asn = 'AS' + m.asn;
    return m;
}

function routeSplitInfo(node) {
    var out = { running: '', final: '', finalSelect: '', policyGroup: '', matches: [] };
    try { out.policyGroup = String(PARAMS.policyGroup || ''); } catch (e) {}
    try {
        var c = JSON.parse($config.getConfig() || '{}');
        out.running = c.running_model === 0 ? '全局直连' : c.running_model === 1 ? '规则分流' : c.running_model === 2 ? '全局代理' : ('未知(' + c.running_model + ')');
        out.final = String(c.final || '');
        var sel = c.policy_select || {};
        out.finalSelect = String(sel[out.final] || '');
        var groups = c.all_policy_groups || [];
        for (var i = 0; i < groups.length; i++) {
            var cur = groups[i], seen = 0;
            while (cur && sel[cur] && seen < 12) {
                var nxt = String(sel[cur]);
                if (nxt === node) { out.matches.push(groups[i]); break; }
                cur = nxt; seen++;
            }
        }
    } catch (e) {}
    return out;
}

function countryFlag(cc) {
    cc = String(cc || '').toUpperCase();
    if (!/^[A-Z]{2}$/.test(cc)) return '';
    return String.fromCodePoint(0x1F1E6 + cc.charCodeAt(0) - 65, 0x1F1E6 + cc.charCodeAt(1) - 65);
}

function routeJoin(a) { return a.filter(function (x) { return x; }).join(' · '); }

function routePlace(ip, p, meta) {
    var cc = String((p && p.countryCode) || meta.cc || '').toUpperCase();
    var country = String((p && p.country) || '').replace(/亞/g, '亚');
    var region = String((p && p.region) || '');
    var city = String((p && p.city) || '');
    if (cc === 'CN') {
        if (region && !/(省|市|自治区|特别行政区)$/.test(region)) region += '省';
        if (city && !/市$/.test(city)) city += '市';
    }
    var isp = String((p && (p.isp || p.org)) || meta.org || '');
    if (/China Mobile/i.test(isp)) isp = '中国移动';
    else if (/China Unicom/i.test(isp)) isp = '中国联通';
    else if (/China Telecom/i.test(isp)) isp = '中国电信';
    return { cc: cc, country: country, region: region, city: city, isp: isp };
}

function routePlaceText(p) {
    var flag = countryFlag(p.cc);
    var loc = [];
    if (p.country && p.cc !== 'CN') loc.push(p.country);
    if (p.region) loc.push(p.region);
    if (p.city) loc.push(p.city);
    if (!loc.length && p.country) loc.push(p.country);
    return (flag ? flag + ' ' : '') + (loc.join(' ') || '—');
}

function routeSplitLine(split) {
    var bits = [];
    if (split.running) bits.push(split.running);
    if (split.policyGroup) bits.push('策略组 ' + split.policyGroup);
    else if (split.matches && split.matches.length) bits.push('策略组 ' + split.matches.join('、'));
    if (split.final) bits.push(split.final + (split.finalSelect ? ' → ' + split.finalSelect : ''));
    return bits.join(' · ');
}

function buildRoutePlain(node, directIp, d, exitIp, e, split) {
    var lines = ['入口落地查询', ''];
    lines.push('IP：' + showIp(directIp));
    lines.push('位置：' + routePlaceText(d));
    lines.push('运营商：' + (d.isp || '—'));
    lines.push('');
    lines.push('落地 IP：' + showIp(exitIp));
    lines.push('位置：' + routePlaceText(e));
    lines.push('运营商：' + (e.isp || '—'));
    lines.push('');
    lines.push('节点：' + (node || '—'));
    if (routeSplitLine(split)) lines.push('附加分流：' + routeSplitLine(split));
    return maskSensitiveText(lines.join('\n'));
}

function buildRouteHtml(node, directIp, d, exitIp, e, split) {
    var box = 'font-size:15px;line-height:1.7';
    return '<div style="font-family:-apple-system,BlinkMacSystemFont,sans-serif;color:#1c1c1e">' +
        '<div style="font-size:22px;font-weight:700">入口落地查询</div>' +
        '<div style="margin-top:14px;' + box + '">' +
            '<div><b>IP：</b>' + esc(showIp(directIp) || '获取失败') + '</div>' +
            '<div><b>位置：</b>' + esc(safeText(routePlaceText(d))) + '</div>' +
            '<div><b>运营商：</b>' + esc(safeText(d.isp || '—')) + '</div>' +
            '<div style="height:12px"></div>' +
            '<div><b>落地 IP：</b>' + esc(showIp(exitIp) || '获取失败') + '</div>' +
            '<div><b>位置：</b>' + esc(safeText(routePlaceText(e))) + '</div>' +
            '<div><b>运营商：</b>' + esc(safeText(e.isp || '—')) + '</div>' +
            '<div style="height:12px"></div>' +
            '<div><b>节点：</b><span style="color:#0a84ff">' + esc(safeText(node || '—')) + '</span></div>' +
        '</div>' +
        (routeSplitLine(split) ? '<div style="margin-top:8px;font-size:12px;color:#8e8e93">附加分流：' + esc(routeSplitLine(split)) + '</div>' : '') +
        '<div style="margin-top:8px;font-size:11px;color:#999">' + esc('生成：' + new Date().toISOString().replace('T', ' ').replace('Z', ' UTC')) + '</div></div>';
}

function mainRoute() {
    var entry = routeEntryInfo();
    return Promise.all([
        resolveDirectIp().catch(function () { return ''; }),
        CONFIG.targetIP ? Promise.resolve(CONFIG.targetIP) : resolveExitIp().catch(function () { return ''; })
    ]).then(function (ips) {
        var directIp = ips[0] || '', exitIp = ips[1] || '';
        if (!exitIp) throw new Error('未获取到节点落地 IP');
        return Promise.all([
            fetchPing123(directIp, 'DIRECT').catch(function () { return null; }),
            fetchPing123(exitIp).catch(function () { return null; })
        ]).then(function (ps) {
            var dm = routeIpMeta(directIp), em = routeIpMeta(exitIp);
            var d = routePlace(directIp, ps[0], dm), e = routePlace(exitIp, ps[1], em);
            var split = routeSplitInfo(NODE_NAME);
            var plain = buildRoutePlain(NODE_NAME, directIp, d, exitIp, e, split);
            var html = buildRouteHtml(NODE_NAME, directIp, d, exitIp, e, split);
            try {
                if (typeof $notification !== 'undefined' && $notification && $notification.post) {
                    $notification.post('入口落地查询 · ' + (NODE_NAME || '当前线路'), '', plain, { clipboard: plain });
                }
            } catch (err) {}
            var out = { title: '\u200b', content: plain, htmlMessage: html };
            dbg(plain);
            $done(out);
            return out;
        });
    }).catch(function (e) {
        var msg = maskSensitiveText('入口落地查询失败：' + ((e && e.message) || e));
        console.log('[IP-Purity] ' + msg);
        $done({ content: msg });
    });
}

/* ------------------------------------------------------------------ */
/* 分流检测（generic 第四入口，PRESET_MODE = 'split'）                  */
/* ------------------------------------------------------------------ */

var SPLIT_ICON_BASE = 'https://raw.githubusercontent.com/RikkaSaiko1/clash_config/dd084dd3b3176748248be0f109abe213ee5a2122/Loon/ip-purity-app-icons/';

var SPLIT_CATS = [
    { id: 'ai', label: 'AI 服务' },
    { id: 'video', label: '视频 / 流媒体' },
    { id: 'social', label: '社交 / 通讯' },
    { id: 'dev', label: '游戏 / 开发工具' },
    { id: 'cloud', label: '音乐 / 云服务 / 其它' }
];

// policy 字段是各应用代表域名在当前 Loon 配置里实际命中的策略组 / 内置策略
// （用 Loon 规则引擎逐域名核对过）；运行时再按 policy_select 实时展开到最终节点。
var SPLIT_APPS = [
    { id: 'chatgpt', name: 'ChatGPT', cat: 'ai', host: 'chatgpt.com', policy: 'AI' },
    { id: 'claude', name: 'Claude', cat: 'ai', host: 'claude.ai', policy: 'AI' },
    { id: 'gemini', name: 'Gemini', cat: 'ai', host: 'gemini.google.com', policy: 'AI' },
    { id: 'copilot', name: 'Copilot', cat: 'ai', host: 'copilot.microsoft.com', policy: '兜底后备策略' },
    { id: 'grok', name: 'Grok', cat: 'ai', host: 'grok.com', policy: 'AI' },
    { id: 'perplexity', name: 'Perplexity', cat: 'ai', host: 'perplexity.ai', policy: 'AI' },
    { id: 'deepseek', name: 'DeepSeek', cat: 'ai', host: 'chat.deepseek.com', policy: 'DIRECT' },
    { id: 'qwen', name: '通义千问', cat: 'ai', host: 'chat.qwen.ai', policy: '兜底后备策略' },
    { id: 'yuanbao', name: '腾讯元宝', cat: 'ai', host: 'yuanbao.tencent.com', policy: 'DIRECT' },
    { id: 'zhipu', name: '智谱清言', cat: 'ai', host: 'chatglm.cn', policy: 'DIRECT' },

    { id: 'youtube', name: 'YouTube', cat: 'video', host: 'www.youtube.com', policy: '兜底后备策略' },
    { id: 'netflix', name: 'Netflix', cat: 'video', host: 'www.netflix.com', policy: '兜底后备策略' },
    { id: 'disney', name: 'Disney+', cat: 'video', host: 'www.disneyplus.com', policy: '兜底后备策略' },
    { id: 'primevideo', name: 'Prime Video', cat: 'video', host: 'www.primevideo.com', policy: '兜底后备策略' },
    { id: 'twitch', name: 'Twitch', cat: 'video', host: 'www.twitch.tv', policy: '兜底后备策略' },
    { id: 'tiktok', name: 'TikTok', cat: 'video', host: 'www.tiktok.com', policy: '兜底后备策略' },
    { id: 'emby', name: 'Emby', cat: 'video', host: 'emby.media', policy: 'emby' },

    { id: 'x', name: 'X', cat: 'social', host: 'x.com', policy: '兜底后备策略' },
    { id: 'telegram', name: 'Telegram', cat: 'social', host: 'telegram.org', policy: '兜底后备策略' },
    { id: 'discord', name: 'Discord', cat: 'social', host: 'discord.com', policy: '兜底后备策略' },
    { id: 'instagram', name: 'Instagram', cat: 'social', host: 'www.instagram.com', policy: 'AI' },
    { id: 'line', name: 'LINE', cat: 'social', host: 'line.me', policy: '兜底后备策略' },
    { id: 'facebook', name: 'Facebook', cat: 'social', host: 'www.facebook.com', policy: 'AI' },
    { id: 'whatsapp', name: 'WhatsApp', cat: 'social', host: 'www.whatsapp.com', policy: 'AI' },
    { id: 'reddit', name: 'Reddit', cat: 'social', host: 'www.reddit.com', policy: '兜底后备策略' },
    { id: 'snapchat', name: 'Snapchat', cat: 'social', host: 'www.snapchat.com', policy: '兜底后备策略' },
    { id: 'pinterest', name: 'Pinterest', cat: 'social', host: 'www.pinterest.com', policy: '兜底后备策略' },

    { id: 'steam', name: 'Steam', cat: 'dev', host: 'store.steampowered.com', policy: '兜底后备策略' },
    { id: 'github', name: 'GitHub', cat: 'dev', host: 'github.com', policy: '兜底后备策略' },
    { id: 'docker', name: 'Docker', cat: 'dev', host: 'hub.docker.com', policy: '兜底后备策略' },
    { id: 'figma', name: 'Figma', cat: 'dev', host: 'www.figma.com', policy: '兜底后备策略' },
    { id: 'notion', name: 'Notion', cat: 'dev', host: 'www.notion.so', policy: '兜底后备策略' },

    { id: 'spotify', name: 'Spotify', cat: 'cloud', host: 'www.spotify.com', policy: '兜底后备策略' },
    { id: 'google', name: 'Google', cat: 'cloud', host: 'www.google.com', policy: '兜底后备策略' },
    { id: 'apple', name: 'Apple', cat: 'cloud', host: 'www.apple.com', policy: 'DIRECT' },
    { id: 'microsoft', name: 'Microsoft', cat: 'cloud', host: 'www.microsoft.com', policy: '兜底后备策略' },
    { id: 'pikpak', name: 'PikPak', cat: 'cloud', host: 'mypikpak.com', policy: 'DIRECT' },
    { id: 'pixiv', name: 'Pixiv', cat: 'cloud', host: 'www.pixiv.net', policy: '兜底后备策略' },
    { id: 'ehentai', name: 'E-Hentai', cat: 'cloud', host: 'e-hentai.org', policy: '兜底后备策略' },
    { id: 'paypal', name: 'PayPal', cat: 'cloud', host: 'www.paypal.com', policy: '兜底后备策略' }
];

function splitGetConfig() {
    var c = {};
    try {
        if (typeof $config !== 'undefined' && $config && $config.getConfig) c = JSON.parse($config.getConfig() || '{}') || {};
    } catch (e) {}
    return c;
}

/* ---- 在线规则匹配：直接问 Loon 自己的规则引擎，不依赖内置快照 ---- */
var SPLIT_MCP_URL = 'http://127.0.0.1:9270/mcp';
var SPLIT_MCP_TOKEN_KEY = 'ip-toolbox.mcpToken';
var SPLIT_RULE_CACHE_KEY = 'ip-toolbox.ruleCache.v1';
var SPLIT_RULE_BUDGET_MS = 95000;

function splitStoreRead(key) {
    try { return $persistentStore.read(key) || ''; } catch (e) { return ''; }
}

function splitStoreWrite(value, key) {
    try { return $persistentStore.write(value, key); } catch (e) { return false; }
}

// Token 来源优先级：命名参数 mcpToken → $argument 里的位置参数（第三个值）→ 上次存下的值。
// 位置参数形式（插件里写 {${debugLog}, ${maskIP}, ${mcpToken}}）不会带 key，
// 所以这里按「像 token 的那一段」来识别，而不是依赖 k=v。
function splitTokenFromRaw() {
    try {
        var raw = (typeof $argument === 'string') ? $argument : (($argument && typeof $argument === 'object') ? JSON.stringify($argument) : '');
        if (!raw) return '';
        var parts = String(raw).split(/[&,;"'\s]+/);
        for (var i = 0; i < parts.length; i++) {
            var p = parts[i].trim();
            if (p.indexOf('=') !== -1) p = p.slice(p.indexOf('=') + 1).trim();
            if (/^[A-Za-z0-9_\-\.]{24,}$/.test(p)) return p;
        }
    } catch (e) {}
    return '';
}

function splitToken() {
    var tok = CONFIG.mcpToken || splitTokenFromRaw();
    if (tok) {
        if (splitStoreRead(SPLIT_MCP_TOKEN_KEY) !== tok) splitStoreWrite(tok, SPLIT_MCP_TOKEN_KEY);
        return tok;
    }
    return splitStoreRead(SPLIT_MCP_TOKEN_KEY);
}

function splitMcpCall(toolName, args, cb) {
    var token = splitToken();
    if (!token) { cb({ error: 'no_token' }); return; }
    var called = false;
    function finish(res) { if (called) return; called = true; cb(res); }
    var body = JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: toolName, arguments: args } });
    try {
        $httpClient.post({
            url: SPLIT_MCP_URL,
            headers: {
                'Content-Type': 'application/json',
                'Accept': 'application/json, text/event-stream',
                'Authorization': 'Bearer ' + token
            },
            body: body,
            timeout: 10,
            node: 'DIRECT'
        }, function (error, response, data) {
            if (error) { finish({ error: 'net' }); return; }
            try {
                var j = JSON.parse(data);
                var sc = j.result && j.result.structuredContent;
                finish(sc || { error: 'no_structured' });
            } catch (e) { finish({ error: 'parse' }); }
        });
    } catch (e) { finish({ error: 'throw' }); }
}

function splitRuleCacheGet() {
    var raw = splitStoreRead(SPLIT_RULE_CACHE_KEY);
    if (!raw) return null;
    try {
        var o = JSON.parse(raw);
        return (o && o.map) ? o : null;
    } catch (e) { return null; }
}

// 单个域名在线匹配。
// 实测（Loon 3.5.5 实机）：
//  · resolve:false 直接命中纯域名规则，最快也最稳；
//  · 命不中会返回 needs_dns —— 说明要按 IP 判 GEOIP / IP-CIDR；
//  · resolve:true 让服务端自己解析会引发 rule_match_busy 风暴，几乎必然失败；
//  · 正确做法是先用 loon_dns_query 拿 A 记录，再把 ip 传给 loon_rule_match（实测 100% 命中）。
// 本地 DNS 解析（$dns.query，回调是 (error, result)，result.answers[].value 就是 IP），
// 比再走一次 MCP 快很多，也少占一次规则引擎通道。
function splitResolveHost(host, cb) {
    var finished = false;
    function fin(ip) { if (finished) return; finished = true; cb(ip || ''); }
    try {
        if (typeof $dns !== 'undefined' && $dns && $dns.query) {
            $dns.query({ domain: host }, function (err, res) {
                var ip = '';
                try {
                    var ans = (res && (res.answers || res.addresses)) || [];
                    for (var i = 0; i < ans.length && !ip; i++) {
                        var a = ans[i];
                        var v = typeof a === 'string' ? a : (a && (a.value || a.address || a.data));
                        if (v && /^\d+\.\d+\.\d+\.\d+$/.test(String(v))) ip = String(v);
                    }
                } catch (e) {}
                fin(ip);
            });
            setTimeout(function () { fin(''); }, 6000);
            return;
        }
    } catch (e) {}
    fin('');
}

// 只做域名匹配：便宜、快，用于第一段全量扫一遍。
function splitMatchDomainOnly(host, done) {
    var attempt = 0;
    function byDomain() {
        splitMcpCall('loon_rule_match', { host: host, resolve: false }, function (sc) {
            if (sc && sc.policy) { done({ policy: sc.policy, revision: sc.revision || '' }); return; }
            if (sc && sc.status === 'needs_dns') { done({ policy: '', revision: sc.revision || '', needsDns: true }); return; }
            attempt++;
            if (attempt <= 14) { byDomain(); return; }
            done({ policy: '', revision: (sc && sc.revision) || '' });
        });
    }
    byDomain();
}

// 直接按 IP 匹配（needs_dns 的第二段用）：先本地解析，再把 ip 传给规则引擎。
// rule_match_busy 是常态，必须连续重试（实测 5 次内几乎必中）。
function splitMatchHostByIp(host, done) {
    splitResolveHost(host, function (ip) {
        if (!ip) { done({ policy: '', needsDns: true }); return; }
        var attempt = 0;
        function go() {
            splitMcpCall('loon_rule_match', { host: host, ip: ip, resolve: false }, function (sc) {
                if (sc && sc.policy) { done({ policy: sc.policy, revision: sc.revision || '', viaIp: true }); return; }
                attempt++;
                if (attempt <= 12) { go(); return; }
                done({ policy: '', revision: (sc && sc.revision) || '', needsDns: true });
            });
        }
        go();
    });
}

// 在线查询域名命中策略（两段式，一轮跑满 40/40）。
// 实测（Loon 3.5.5，40 域名 × 多轮）：
//  · 必须严格串行：规则引擎同一时刻只处理一个匹配，并发即 rule_match_busy；
//  · 第一段 resolve:false 只查域名规则，40 个约 0.4s，能直接命中 20 个；
//  · 其余 20 个返回 needs_dns（命中 GEOIP / IP-CIDR），必须先解析 IP 再按 IP 匹配，
//    单个域名平均 1~2 次尝试即成功，带重试可稳定 20/20；
//  · 缓存里已有的域名不重复查，规则 revision 变了才整份作废。
function splitFetchRules(hosts, done) {
    var t0 = Date.now();
    var cache = splitRuleCacheGet();
    var result = { map: {}, revision: '', live: false, cached: false, failed: [], liveCount: 0, fromCache: 0, viaIp: 0 };
    if (!splitToken()) { done(result); return; }

    // 规则 revision 变了（改规则/换订阅/切策略）就整份作废，保证「分流变了就重新查」。
    var cachedMap = (cache && cache.map) ? cache.map : {};
    var cachedRev = (cache && cache.revision) ? cache.revision : '';
    for (var c = 0; c < hosts.length; c++) {
        var cv = cachedMap[hosts[c]];
        if (cv && cv.policy) { result.map[hosts[c]] = cv.policy; result.fromCache++; }
    }
    result.revision = cachedRev;

    // 只查缓存里还没有的域名
    var todo = [];
    for (var t = 0; t < hosts.length; t++) if (!result.map[hosts[t]]) todo.push(hosts[t]);
    if (!todo.length) {
        result.live = true;
        result.cached = true;
        result.liveCount = hosts.length;
        done(result);
        return;
    }
    var needsDns = [];

    var i = 0;
    function invalidateIfRevisionChanged(rev) {
        if (!rev) return;
        if (result.revision && rev !== result.revision) {
            // 规则已变：丢掉旧缓存，只保留本轮新查到的
            var fresh = {};
            for (var k in result.map) {
                if (Object.prototype.hasOwnProperty.call(result.map, k) && result.map[k]) fresh[k] = result.map[k];
            }
            result.map = fresh;
            result.fromCache = 0;
        }
        result.revision = rev;
    }
    function step() {
        if (i >= todo.length || (Date.now() - t0) > SPLIT_RULE_BUDGET_MS) { stage2(); return; }
        var host = todo[i++];
        splitMatchDomainOnly(host, function (r) {
            invalidateIfRevisionChanged(r.revision);
            if (r.policy) {
                result.map[host] = r.policy;
                result.liveCount++;
            } else if (r.needsDns) {
                needsDns.push(host);
            } else {
                result.failed.push(host);
            }
            step();
        });
    }
    function stage2() {
        var j = 0;
        function step2() {
            if (j >= needsDns.length || (Date.now() - t0) > SPLIT_RULE_BUDGET_MS) { finish(); return; }
            var host = needsDns[j++];
            splitMatchHostByIp(host, function (r) {
                if (r.policy) {
                    result.map[host] = r.policy;
                    result.liveCount++;
                    result.viaIp++;
                } else result.failed.push(host);
                if (r.revision && !result.revision) result.revision = r.revision;
                step2();
            });
        }
        step2();
    }
    function finish() {
        var covered = 0;
        for (var m = 0; m < hosts.length; m++) if (result.map[hosts[m]]) covered++;
        result.live = covered > 0;
        result.cached = covered === hosts.length && result.liveCount === 0;
        if (result.live) {
            var outMap = {};
            for (var n = 0; n < hosts.length; n++) if (result.map[hosts[n]]) outMap[hosts[n]] = { policy: result.map[hosts[n]] };
            splitStoreWrite(JSON.stringify({ revision: result.revision, map: outMap }), SPLIT_RULE_CACHE_KEY);
        }
        done(result);
    }
    step();
}

function splitIsBuiltinPolicy(name) {
    var p = String(name || '').toUpperCase();
    return p === 'DIRECT' || p.indexOf('REJECT') === 0;
}

function splitHasPolicy(cfg, name) {
    name = String(name || '');
    if (!name) return false;
    if (splitIsBuiltinPolicy(name)) return true;
    var groups = cfg.all_policy_groups || [];
    for (var i = 0; i < groups.length; i++) if (String(groups[i]) === name) return true;
    var sel = cfg.policy_select || {};
    return Object.prototype.hasOwnProperty.call(sel, name);
}

function splitFallbackPolicy(app, cfg) {
    var groups = cfg.all_policy_groups || [];
    var sel = cfg.policy_select || {};
    function find(names) {
        for (var n = 0; n < names.length; n++) {
            for (var i = 0; i < groups.length; i++) if (String(groups[i]).toUpperCase() === names[n].toUpperCase()) return String(groups[i]);
            for (var k in sel) if (Object.prototype.hasOwnProperty.call(sel, k) && String(k).toUpperCase() === names[n].toUpperCase()) return String(k);
        }
        return '';
    }
    var alt = '';
    if (app.cat === 'ai') alt = find(['AI', '人工智能', 'OpenAI', 'ChatGPT']);
    if (app.id === 'emby') alt = alt || find(['emby', 'Emby']);
    alt = alt || find(['PROXY', '代理', '节点选择', 'Proxy']);
    return alt || String(cfg.final || 'DIRECT');
}

function splitEffectivePolicy(app, cfg) {
    var rm = Number(cfg.running_model);
    if (rm === 0) return 'DIRECT';
    if (rm === 2) return String(cfg.global_proxy || 'PROXY');
    var p = String(app.policy || '');
    if (splitHasPolicy(cfg, p)) return p;
    if ((p === '兜底后备策略') && cfg.final) return String(cfg.final);
    return splitFallbackPolicy(app, cfg);
}

// 在线结果优先：拿到了实测命中的策略组就用它，拿不到才退回内置快照。
function splitPolicyFor(app, cfg, liveMap) {
    if (liveMap && liveMap[app.host]) return String(liveMap[app.host]);
    return splitEffectivePolicy(app, cfg);
}

function splitNextPolicy(name, cfg, lookup) {
    if (!name || splitIsBuiltinPolicy(name)) return '';
    var sel = cfg.policy_select || {};
    var nxt = sel[name];
    if (!nxt && typeof lookup === 'function') {
        try { nxt = lookup(name); } catch (e) {}
    }
    nxt = nxt ? String(nxt) : '';
    if (!nxt || nxt === name) return '';
    return nxt;
}

function splitBuildChain(policy, cfg, lookup) {
    var chain = [];
    var seen = {};
    var cur = String(policy || '');
    while (cur && !seen[cur] && chain.length < 16) {
        chain.push(cur);
        seen[cur] = true;
        cur = splitNextPolicy(cur, cfg, lookup);
    }
    return chain;
}

function splitChainDisplay(chain) {
    if (!chain || !chain.length) return '—';
    if (String(chain[0]).toUpperCase() === 'DIRECT') return 'DIRECT（直连）';
    if (String(chain[0]).toUpperCase().indexOf('REJECT') === 0) return String(chain[0]);
    return chain.join(' → ');
}

// $config.getConfig().policy_select 会漏掉一部分策略组（例如当前配置里的 emby）。
// 对缺失项用 $config.getSubPolicies 取默认首项补齐，再沿 policy_select 展开整条链。
function splitFillSelections(cfg, done) {
    var sel = cfg.policy_select || {};
    cfg.policy_select = sel;
    var groups = cfg.all_policy_groups || [];
    var need = [];
    for (var i = 0; i < groups.length; i++) {
        var g = String(groups[i]);
        var cur = sel[g];
        if (cur === undefined || cur === null || !String(cur).trim() || String(cur) === 'null') need.push(g);
    }
    if (!need.length || typeof $config === 'undefined' || !$config || !$config.getSubPolicies) {
        done();
        return;
    }
    var left = need.length;
    var finished = false;
    var timer = setTimeout(function () {
        if (finished) return;
        finished = true;
        done();
    }, 2500);
    function finishOne() {
        left--;
        if (left > 0 || finished) return;
        finished = true;
        try { clearTimeout(timer); } catch (e) {}
        done();
    }
    for (i = 0; i < need.length; i++) {
        (function (group) {
            var called = false;
            function cb(res) {
                if (called) return;
                called = true;
                try {
                    var arr = res;
                    if (typeof res === 'string') arr = JSON.parse(res);
                    if (arr && arr.length) {
                        var first = arr[0];
                        var name = typeof first === 'string' ? first : (first && (first.name || first.policy || first.value));
                        if (name && !sel[group]) sel[group] = String(name);
                    }
                } catch (e) {}
                finishOne();
            }
            try {
                $config.getSubPolicies(group, cb);
            } catch (e) {
                cb(null);
            }
        })(need[i]);
    }
}

function buildSplitModel(cfg, lookup, liveMap, liveInfo) {
    cfg = cfg || {};
    var rm = Number(cfg.running_model);
    var modeText = rm === 0 ? '全局直连' : rm === 2 ? '全局代理' : '规则分流';
    liveInfo = liveInfo || {};
    var sourceText;
    if (liveInfo.live) {
        var matched = 0;
        for (var m = 0; m < SPLIT_APPS.length; m++) if (liveMap && liveMap[SPLIT_APPS[m].host]) matched++;
        var miss = SPLIT_APPS.length - matched;
        sourceText = '在线实测 · Loon 规则引擎命中 ' + matched + '/' + SPLIT_APPS.length +
            (liveInfo.cached ? ' · 规则未变，复用缓存' : (miss ? ' · ' + miss + ' 个用内置快照' : ''));
    } else if (liveInfo.noToken) {
        sourceText = '内置快照 · 未配置 MCP Token（点一次「同步规则」即可转为在线实测）';
    } else {
        sourceText = '内置快照 · 在线查询未成功，退回内置规则表';
    }
    var finalPolicy = String(cfg.final || '');
    var finalChain = finalPolicy ? splitBuildChain(finalPolicy, cfg, lookup) : [];
    var finalText = splitChainDisplay(finalChain);
    var rows = [];
    var policies = [];
    var policyIndex = {};
    var nodes = [];
    var nodeIndex = {};
    for (var i = 0; i < SPLIT_APPS.length; i++) {
        var app = SPLIT_APPS[i];
        var policy = splitPolicyFor(app, cfg, liveMap);
        var chain = splitBuildChain(policy, cfg, lookup);
        var text = splitChainDisplay(chain);
        var node = chain.length ? chain[chain.length - 1] : policy;
        var nodeIsDirect = String(node).toUpperCase() === 'DIRECT';
        var nodeText = nodeIsDirect ? 'DIRECT（直连）' : node;
        rows.push({ id: app.id, name: app.name, cat: app.cat, host: app.host, policy: policy, chain: chain, chainText: text, node: node, nodeText: nodeText, nodeIsDirect: nodeIsDirect });
        if (!policyIndex[policy]) {
            policyIndex[policy] = { policy: policy, chain: chain, text: text, count: 0 };
            policies.push(policyIndex[policy]);
        }
        policyIndex[policy].count++;
        if (!nodeIndex[node]) {
            nodeIndex[node] = { node: node, nodeText: nodeText, nodeIsDirect: nodeIsDirect, count: 0, from: [], apps: [] };
            nodes.push(nodeIndex[node]);
        }
        nodeIndex[node].count++;
        nodeIndex[node].apps.push(rows[rows.length - 1]);
        var fromText = chain.length > 1 ? chain.slice(0, -1).join(' → ') : policy;
        if (nodeIndex[node].from.indexOf(fromText) < 0) nodeIndex[node].from.push(fromText);
    }
    // DIRECT 放最后，读起来更顺
    policies.sort(function (a, b) { return (a.policy === 'DIRECT' ? 1 : 0) - (b.policy === 'DIRECT' ? 1 : 0); });
    nodes.sort(function (a, b) { return (a.nodeIsDirect ? 1 : 0) - (b.nodeIsDirect ? 1 : 0); });
    return { mode: rm, modeText: modeText, sourceText: sourceText, live: !!liveInfo.live, final: finalPolicy, finalChain: finalChain, finalText: finalText, finalNode: finalChain.length ? finalChain[finalChain.length - 1] : finalPolicy, rows: rows, policies: policies, nodes: nodes };
}

function buildSplitPlain(model) {
    var lines = ['分流检测', '', '运行模式：' + model.modeText + ' · ' + model.rows.length + ' 个主流应用'];
    lines.push('规则来源：' + model.sourceText);
    lines.push('最终节点：' + model.finalNode + (String(model.finalNode).toUpperCase() === 'DIRECT' ? '（直连）' : ''));
    lines.push('最终策略链：' + model.finalText);
    lines.push('', '── 节点分流 ──');
    for (var i = 0; i < model.nodes.length; i++) {
        var n = model.nodes[i];
        lines.push('', '  ' + n.nodeText + ' · ' + n.count + ' 个应用（' + n.from.join(' / ') + '）');
        for (var j = 0; j < n.apps.length; j++) {
            lines.push('    ' + n.apps[j].name);
        }
    }
    return maskSensitiveText(lines.join('\n'));
}

function splitPolicyColor(policy) {
    var u = String(policy || '').toUpperCase();
    if (u === 'DIRECT') return '#1f8f3c';
    if (u.indexOf('REJECT') === 0) return '#c62828';
    return '#0a84ff';
}

function splitAppIcon(id, size) {
    var s = size || 16;
    return '<img src="' + SPLIT_ICON_BASE + id + '.png" width="' + s + '" height="' + s + '" style="display:block;border:0" alt="">';
}

// 应用单元格：图标 + 名称各占一格，靠表格单元格垂直居中，两列并排显示。
function splitAppCells(app) {
    return '<td style="width:22px;padding:3px 0;vertical-align:middle">' + splitAppIcon(app.id, 16) + '</td>' +
        '<td style="padding:3px 0 3px 7px;vertical-align:middle;font-size:13px;color:#1c1c1e;white-space:nowrap;overflow:hidden">' + esc(app.name) + '</td>';
}

function buildSplitHtml(model) {
    var finalNodeColor = splitPolicyColor(model.finalNode);
    var liveColor = model.live ? '#1f8f3c' : '#c26a00';
    var out = '<div style="max-width:100%;box-sizing:border-box;overflow:hidden;font-family:-apple-system,BlinkMacSystemFont,sans-serif;font-size:15px;line-height:1.5;color:#1c1c1e">' +
        '<div style="font-size:20px;font-weight:700">分流检测</div>' +
        '<div style="margin-top:3px;font-size:12px;color:#8e8e93">' + esc(model.modeText) + ' · ' + model.rows.length + ' 个应用</div>' +
        '<div style="margin-top:1px;font-size:11px;color:' + liveColor + ';word-break:break-all">' + esc(model.sourceText) + '</div>' +
        '<div style="margin-top:12px;padding:10px 12px;background:#f2f7ff;border-radius:10px">' +
            '<div style="font-size:11px;color:#6b7280">最终节点</div>' +
            '<div style="margin-top:1px;font-size:18px;font-weight:700;color:' + finalNodeColor + ';word-break:break-all">' + esc(model.finalNode) + '</div>' +
            '<div style="margin-top:2px;font-size:11px;color:#8e8e93;word-break:break-all">' + esc(model.finalText) + '</div>' +
        '</div>' +
        '<div style="margin-top:18px;font-size:13px;font-weight:700;color:#6b7280">节点分流</div>';
    for (var i = 0; i < model.nodes.length; i++) {
        var n = model.nodes[i];
        var color = splitPolicyColor(n.node);
        out += '<div style="margin-top:14px;border-left:3px solid ' + color + ';padding-left:9px">' +
            '<table style="width:100%;border-collapse:collapse">' +
            '<tr><td style="padding:0;vertical-align:middle;font-size:15px;font-weight:700;color:' + color + ';word-break:break-all">' + esc(n.nodeText) + '</td>' +
            '<td style="padding:0 0 0 8px;vertical-align:middle;text-align:right;font-size:12px;color:#8e8e93;white-space:nowrap">' + n.count + ' 个应用</td></tr>' +
            '</table>' +
            '<div style="margin-top:1px;font-size:11px;color:#8e8e93;word-break:break-all">' + esc(n.from.join(' / ')) + '</div>' +
            '</div>';
        out += '<table style="width:100%;table-layout:fixed;border-collapse:collapse;margin-top:4px">';
        for (var j = 0; j < n.apps.length; j += 2) {
            out += '<tr>' + splitAppCells(n.apps[j]);
            if (n.apps[j + 1]) out += splitAppCells(n.apps[j + 1]);
            else out += '<td style="width:22px"></td><td></td>';
            out += '</tr>';
        }
        out += '</table>';
    }
    out += '<div style="margin-top:14px;font-size:11px;color:#b0b0b5">在线实测 · 图标来自项目 svg 图标集</div></div>';
    return out;
}

function mainSplit() {
    try {
        var cfg = splitGetConfig();
        splitFillSelections(cfg, function () {
            var lookup = function (name) {
                try {
                    if (typeof $config !== 'undefined' && $config && $config.getSelectedPolicy) {
                        var v = $config.getSelectedPolicy(name);
                        if (v !== undefined && v !== null && String(v) !== 'null') return v;
                    }
                } catch (e) {}
                return '';
            };
            var hosts = [];
            for (var h = 0; h < SPLIT_APPS.length; h++) hosts.push(SPLIT_APPS[h].host);
            splitFetchRules(hosts, function (live) {
                var liveInfo = { live: live.live, cached: live.cached, failed: live.failed, fromCache: live.fromCache, noToken: !splitToken() };
                var model = buildSplitModel(cfg, lookup, live.map, liveInfo);
                var plain = buildSplitPlain(model);
                var html = buildSplitHtml(model);
                try {
                    if (typeof $notification !== 'undefined' && $notification && $notification.post) {
                        $notification.post('分流检测 · ' + model.modeText, model.rows.length + ' 个主流应用 · ' + model.nodes.length + ' 个出口节点', plain, { clipboard: plain });
                    }
                } catch (err) {}
                var out = { title: '\u200b', content: plain, htmlMessage: html };
                dbg(plain);
                $done(out);
            });
        });
    } catch (e) {
        var msg = maskSensitiveText('分流检测失败：' + ((e && e.message) || e));
        console.log('[IP-Purity] ' + msg);
        $done({ content: msg });
    }
}

function sourceFail(key, name, url, err) {
    return { key: key, name: name, ok: false, url: url, error: (err && err.message) || String(err) || 'unknown' };
}

function buildExtraInfo(results, ip2usage) {
    var cm = null, ipf = null;
    for (var i = 0; i < results.length; i++) {
        if (results[i].key === 'checkmyip') cm = results[i];
        if (results[i].key === 'ipfinal') ipf = results[i];
    }
    var fields = [];
    if (cm && cm.registryCountry) {
        fields.push({ label: 'IP 注册地址', value: cm.registryCountry + (cm.registryRir ? ' · ' + cm.registryRir : '') });
    }
    if (ipf && ipf.geoCountry) {
        var loc = [ipf.geoCountry, ipf.geoRegion, ipf.geoCity].filter(Boolean).join(' · ');
        var match = cm && cm.registryCountry && ipf.geoCountryCode && cm.registryCountry === ipf.geoCountryCode;
        fields.push({ label: 'IP 归属地检测', value: loc + (match ? '（与注册地一致 · 原生 IP）' : '（与注册地不一致 · 广播 IP）') });
    } else if (cm && cm.geoText) {
        fields.push({ label: 'IP 归属地检测', value: cm.geoText });
    }
    if (ip2usage) fields.push({ label: 'IP 类型 · IP2', value: ip2usage });
    if (ipf && ipf.usageBySource && ipf.usageBySource.abuseipdb) {
        var abu = ipf.usageBySource.abuseipdb;
        fields.push({ label: 'IP 类型 · ABU', value: abu + (abu === 'hosting' ? '（机房 / 托管）' : '') });
    }

    var reasons = [];
    if (ipf && ipf.scoreReasons && ipf.scoreReasons.length) {
        for (i = 0; i < ipf.scoreReasons.length; i++) {
            var sr = ipf.scoreReasons[i];
            reasons.push({ tone: sr.type || '', text: sr.text || '' });
        }
    }
    return { fields: fields, reasons: reasons };
}

// 顺序执行其余 6 个站点：Loon 的 $httpClient 同时并发 6 路时偶发 HTTP 0 超时，
// 逐个跑每个站点再各重试一次，结果更稳。
function runSequentialSources(ip) {
    var enc = encodeURIComponent(ip);
    var defs = [
        { key: 'checkmyip', name: 'CheckMyIP', fn: fetchCheckmyip, url: 'https://checkmyip.com/ip/' + enc },
        { key: 'cdnping', name: 'cdnping', fn: fetchCdnping, url: 'https://cdnping.org/ip/' + enc },
        { key: 'ippure', name: 'IPPure', fn: fetchIppure, url: 'https://ippure.com/?ip=' + enc },
        { key: 'netcoffee', name: 'Net.Coffee', fn: fetchIpnetcoffee, url: 'https://ip.net.coffee/ip/' + enc },
        { key: 'ping123', name: 'ping123', fn: fetchPing123, url: 'https://ping123.app/?q=' + enc },
        { key: 'ipfinal', name: 'IPFinal', fn: fetchIpfinal, url: 'https://ipfinal.com/ip?q=' + enc }
    ];
    var results = [];
    var index = 0;
    function nextDef() {
        if (index >= defs.length) return Promise.resolve(results);
        var d = defs[index++];
        var tries = 0;
        function attempt() {
            return d.fn(ip).catch(function (e) {
                tries++;
                if (tries < 2) {
                    return new Promise(function (res) { setTimeout(res, 700); }).then(attempt);
                }
                return sourceFail(d.key, d.name, d.url, e);
            });
        }
        return attempt().then(function (r) { results.push(r); return nextDef(); });
    }
    return nextDef();
}

/* ------------------------------------------------------------------ */
/* Main                                                               */
/* ------------------------------------------------------------------ */

function main() {
    var ipPromise = CONFIG.targetIP ? Promise.resolve(CONFIG.targetIP) : resolveExitIp();
    return ipPromise.then(function (ip) {
        ip = String(ip || '').trim();
        if (!validIp(ip)) throw new Error('未获取到有效的出口 IP：' + (ip || 'empty'));

        // 先顺序跑 6 个轻量站点；CleanIP 的 challenge 可能要做同步 SHA-256 PoW，
        // 必须等其余 $httpClient 回调完成后再跑，避免阻塞事件循环把它们拖到超时。
        return runSequentialSources(ip).then(function (restResults) {
            return fetchCleanip(ip).catch(function (e) {
                return sourceFail('cleanip', 'CleanIP', 'https://cleanip.io/' + encodeURIComponent(ip), e);
            }).then(function (cleanipRes) {
                var results = [cleanipRes].concat(restResults);
                var nums = [];
                for (var i = 0; i < results.length; i++) if (results[i].ok && typeof results[i].purity === 'number' && isFinite(results[i].purity)) nums.push(results[i].purity);
                var avg = nums.length ? Math.round(nums.reduce(function (a, b) { return a + b; }, 0) / nums.length) : null;
                var okCount = 0;
                for (i = 0; i < results.length; i++) if (results[i].ok) okCount++;

                return fetchIp2locationType(ip).catch(function () { return ''; }).then(function (ip2usage) {
                    var extra = buildExtraInfo(results, ip2usage);
                    var plain = buildPlain(ip, NODE_NAME, results, avg, extra);
                    var html = buildHtml(ip, NODE_NAME, results, avg, extra);

                    try {
                        if (typeof $notification !== 'undefined' && $notification && $notification.post) {
                    $notification.post('IP 纯净度检测 · ' + showIp(ip),
                                (NODE_NAME ? '节点：' + NODE_NAME + ' · ' : '') + okCount + '/' + results.length + ' 站成功' + (avg !== null ? ' · 综合参考 ' + avg + '/100' : ''),
                                plain,
                                { clipboard: plain });
                        }
                    } catch (e) { dbg('notification failed: ' + e); }

                    // 不返回 title：Loon 会在弹窗最上面额外显示一行 title，和 htmlMessage 的标题重复。
                    var out = { title: '\u200b', content: plain, htmlMessage: html };
                    dbg(plain);
                    $done(out);
                    return out;
                });
            });
        });
    }).catch(function (e) {
        var msg = maskSensitiveText('IP 纯净度检测失败：' + ((e && e.message) || e));
        console.log('[IP-Purity] ' + msg);
        $done({ content: msg });
    });
}

if (MODE === 'unlock') mainUnlock();
else if (MODE === 'route') mainRoute();
else if (MODE === 'split') mainSplit();
else main();
