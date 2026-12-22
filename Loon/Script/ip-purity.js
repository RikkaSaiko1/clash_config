/*
 * ip-purity.js — Loon 通用脚本（Generic Script）
 *
 * 从 7 个 IP 纯净度站点聚合查询指定 IP（默认：当前节点的出口 IP）：
 *   CleanIP / CheckMyIP / cdnping / IPPure / Net.Coffee / ping123 / IPFinal
 *
 * 触发方式：Loon 节点列表长按任意节点 -> 「IP 纯净度检测」
 * 需要 Loon 3.5.1 Build 988+（IPFinal 的响应解密使用 $crypto.aes）。
 */

'use strict';

var ARG = {};
if (typeof $argument === 'object' && $argument !== null) ARG = $argument;
else if (typeof $argument === 'string' && $argument.indexOf('=') !== -1) {
    var argParts = $argument.split('&');
    for (var ai = 0; ai < argParts.length; ai++) {
        var ap = argParts[ai].split('=');
        ARG[decodeURIComponent(ap[0])] = decodeURIComponent(ap.slice(1).join('='));
    }
}
var MODE = String(ARG.mode || '').toLowerCase();
var CONFIG = {
    timeoutMs: Math.max(1000, Math.min(30000, (Number(ARG.timeoutSec) || 10) * 1000)),
    debug: !!ARG.debugLog,
    targetIP: (typeof ARG.targetIP === 'string') ? ARG.targetIP.trim() : ''
};

var ENV = (typeof $environment !== 'undefined' && $environment) ? $environment : {};
var PARAMS = ENV.params || {};
var RAW_NODE = PARAMS.node || PARAMS.nodeInfo || null;
var NODE_NAME = '';
if (typeof RAW_NODE === 'string') NODE_NAME = RAW_NODE;
else if (RAW_NODE && typeof RAW_NODE === 'object') NODE_NAME = RAW_NODE.name || RAW_NODE.node || RAW_NODE.id || '';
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

function getJson(url, headers) {
    return httpRequest({ url: url, headers: headers || {} }).then(function (r) {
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

function fetchPing123(ip) {
    var url = 'https://ping123.app/api/lookup?q=' + encodeURIComponent(ip);
    return getJson(url, { 'User-Agent': UA, 'Accept': 'application/json' }).then(function (j) {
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
            apps: j.apps || {}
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
                '<td style="padding:5px 10px 5px 0;font-size:13px;font-weight:600;color:#1c1c1e;border-top:1px solid #e5e5ea">' + esc(extra.fields[i].value) + '</td>' +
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
                '<span style="color:' + color + ';font-weight:700">' + tag + '</span>　' + esc(rr.text) + '</div>';
        }
        parts += '</div>';
    }
    return parts;
}

function buildPlain(ip, node, results, avg, extra) {
    var lines = ['IP 纯净度检测 · ' + ip];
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
    return lines.join('\n');
}

function buildHtml(ip, node, results, avg, extra) {
    var rows = '';
    for (var i = 0; i < results.length; i++) {
        var r = results[i];
        var color = r.ok ? '#1f8f3c' : '#c62828';
        rows += '<tr>' +
            '<td style="padding:7px 6px;border-bottom:1px solid #e5e5ea"><a href="' + esc(r.url) + '" style="color:#0a84ff;text-decoration:none">' + esc(r.name) + '</a></td>' +
            '<td style="padding:7px 6px;border-bottom:1px solid #e5e5ea;font-weight:600;color:' + color + '">' + (r.ok ? esc(r.scoreText) : '失败') + '</td>' +
            '<td style="padding:7px 6px;border-bottom:1px solid #e5e5ea;color:#666">' + (r.ok ? esc(r.detail || '') : esc(r.error || '')) + '</td>' +
            '</tr>';
    }
    var head = '<h2 style="margin:0 0 4px;font-size:20px">IP 纯净度检测</h2>' +
        '<div style="color:#666;margin-bottom:10px">' + esc(ip) + (node ? ' · 节点：' + esc(node) : '') + '</div>';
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

function buildUnlockPlain(ip, node, pingRes, ipfRes, traceMap) {
    var rows = buildUnlockRows(pingRes, ipfRes, traceMap);
    var lines = ['IP 解锁能力检测 · ' + ip];
    if (node) lines.push('节点：' + node);
    var cats = [['ai', UNLOCK_CAT_LABELS.ai], ['video', UNLOCK_CAT_LABELS.video], ['social', UNLOCK_CAT_LABELS.social]];
    var counts = { ok: 0, no: 0, reach: 0 };
    for (var c = 0; c < cats.length; c++) {
        var arr = [];
        for (var i = 0; i < rows.length; i++) if (rows[i].cat === cats[c][0]) arr.push(rows[i].name + ' ' + unlockGlyph(rows[i].status));
        lines.push('');
        lines.push('── ' + cats[c][1] + '（' + arr.length + '）──');
        lines.push('  ' + arr.join(' · '));
    }
    for (i = 0; i < rows.length; i++) counts[rows[i].status]++;
    lines.push('');
    lines.push('共检测 ' + rows.length + ' 个服务：✓ ' + counts.ok + ' 可用 · ✕ ' + counts.no + ' 不可用 · ? ' + counts.reach + ' 待确认');
    lines.push('✓ 可用  ✕ 不可用  ? 按出口地区未知/仅可访问');
    lines.push('');
    lines.push('── 场景适配（IPFinal，分值越高越好） ──');
    if (ipfRes && ipfRes.ok && ipfRes.scoreScenarios && ipfRes.scoreScenarios.length) {
        var sc = ipfRes.scoreScenarios;
        var row = [];
        for (i = 0; i < sc.length; i++) row.push((sc[i].name || sc[i].key || '') + ' ' + sc[i].score + '/100');
        lines.push('  ' + row.join(' · '));
    } else {
        lines.push('  查询失败' + (ipfRes && ipfRes.error ? '：' + ipfRes.error : ''));
    }
    return lines.join('\n');
}

function unlockHtmlCell(r) {
    var color = r.status === 'ok' ? '#1f8f3c' : r.status === 'no' ? '#c62828' : '#8e8e93';
    var iconHtml = r.icon ? '<img src="' + UNLOCK_ICON_BASE + r.icon + '" width="16" height="16" style="vertical-align:middle;margin-right:5px" alt="">' : '';
    return '<td style="width:43%;padding:5px 8px;border-bottom:1px solid #e7e7ec;font-size:14px;font-weight:600;color:#1c1c1e">' + iconHtml + esc(r.name) + '</td>' +
        '<td style="width:7%;padding:5px 4px 5px 0;border-bottom:1px solid #e7e7ec;font-size:15px;font-weight:700;color:' + color + '">' + unlockGlyph(r.status) + '</td>';
}

function buildUnlockHtml(ip, node, pingRes, ipfRes, traceMap) {
    var rows = buildUnlockRows(pingRes, ipfRes, traceMap);
    var counts = { ok: 0, no: 0, reach: 0 };
    for (var i = 0; i < rows.length; i++) counts[rows[i].status]++;
    var head = '<div style="font-size:20px;font-weight:700">🔓 IP 解锁能力检测</div>' +
        '<div style="font-size:13px;color:#86868b;margin-top:2px">' + esc(ip) + (node ? ' · 节点：' + esc(node) : '') + '</div>';
    var summary = '<table role="presentation" style="width:100%;border-collapse:separate;border-spacing:6px 0;margin-top:10px"><tr>' +
        '<td style="width:33%;background:#ecfdf5;padding:8px 4px;text-align:center"><div style="font-size:22px;font-weight:700;line-height:1.1;color:#1f8f3c">' + counts.ok + '</div><div style="font-size:11px;color:#1f8f3c">✓ 可用</div></td>' +
        '<td style="width:33%;background:#fef2f2;padding:8px 4px;text-align:center"><div style="font-size:22px;font-weight:700;line-height:1.1;color:#c62828">' + counts.no + '</div><div style="font-size:11px;color:#c62828">✕ 不可用</div></td>' +
        '<td style="width:33%;background:#f2f2f7;padding:8px 4px;text-align:center"><div style="font-size:22px;font-weight:700;line-height:1.1;color:#6b7280">' + counts.reach + '</div><div style="font-size:11px;color:#6b7280">? 待确认</div></td>' +
        '</tr></table>';

    var cats = [['ai', UNLOCK_CAT_LABELS.ai], ['video', UNLOCK_CAT_LABELS.video], ['social', UNLOCK_CAT_LABELS.social]];
    var body = '';
    for (var c = 0; c < cats.length; c++) {
        var arr = [];
        for (i = 0; i < rows.length; i++) if (rows[i].cat === cats[c][0]) arr.push(rows[i]);
        var grid = '<tr><td colspan="4" style="padding:8px 8px 4px;background:#f2f2f7;font-size:14px;font-weight:700;color:#3a3a3c">' + cats[c][1] + '<span style="font-weight:400;color:#8e8e93"> · ' + arr.length + ' 项</span></td></tr>';
        for (i = 0; i < arr.length; i += 2) {
            grid += '<tr>' + unlockHtmlCell(arr[i]) + (arr[i + 1] ? unlockHtmlCell(arr[i + 1]) : '<td style="width:43%;border-bottom:1px solid #e7e7ec"></td><td style="width:7%;border-bottom:1px solid #e7e7ec"></td>') + '</tr>';
        }
        body += '<table style="width:100%;border-collapse:collapse;margin-top:10px;background:#fff">' + grid + '</table>';
    }

    var sc = '<div style="margin-top:12px;font-size:13px;font-weight:700;color:#3a3a3c">场景适配 · IPFinal（分值越高越好）</div>';
    if (ipfRes && ipfRes.ok && ipfRes.scoreScenarios && ipfRes.scoreScenarios.length) {
        var ss = ipfRes.scoreScenarios;
        var scGrid = '';
        for (i = 0; i < ss.length; i += 3) {
            scGrid += '<tr>';
            for (var j = i; j < i + 3 && j < ss.length; j++) scGrid += '<td style="width:33%;padding:4px 0;font-size:13px"><span style="color:#6b7280">' + esc(ss[j].name || ss[j].key || '') + '</span> <b>' + ss[j].score + '</b></td>';
            while (j < i + 3) { scGrid += '<td style="width:33%"></td>'; j++; }
            scGrid += '</tr>';
        }
        sc += '<table style="width:100%;border-collapse:collapse">' + scGrid + '</table>';
    } else {
        sc += '<div style="color:#c62828;font-size:13px">查询失败' + (ipfRes && ipfRes.error ? '：' + esc(ipfRes.error) : '') + '</div>';
    }

    return '<div style="font-family:-apple-system,BlinkMacSystemFont,sans-serif;font-size:14px;line-height:1.5;color:#1c1c1e">' + head + summary + body + sc +
        '<div style="margin-top:8px;font-size:11px;color:#999">✓ 可用　✕ 不可用　? 待确认（按地区未知 / 仅可访问）　·　' + esc('生成：' + new Date().toISOString().replace('T', ' ').replace('Z', ' UTC')) + '</div></div>';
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
                            $notification.post('IP 解锁能力检测 · ' + ip, NODE_NAME ? '节点：' + NODE_NAME : '', plain, { clipboard: plain });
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
        var msg = 'IP 解锁能力检测失败：' + ((e && e.message) || e);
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
    var ni = PARAMS.nodeInfo;
    if (typeof ni === 'string') { try { ni = JSON.parse(ni); } catch (e) { ni = { name: ni }; } }
    ni = ni || {};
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
    return String.fromCharCode(0x1F1E6 + cc.charCodeAt(0) - 65, 0x1F1E6 + cc.charCodeAt(1) - 65);
}

function routeJoin(a) { return a.filter(function (x) { return x; }).join(' · '); }

function buildRoutePlain(node, directIp, dm, exitIp, em, entry, split) {
    var lines = ['🚪 入口落地查询 · ' + (node || '当前线路'), ''];
    lines.push('🚪 入口 IP（本机直连）：' + (directIp || '获取失败'));
    if (directIp) lines.push('  ' + (countryFlag(dm.cc) ? countryFlag(dm.cc) + ' ' : '') + routeJoin([dm.cc, dm.asn, dm.org]));
    lines.push('📍 落地 IP（节点出口）：' + (exitIp || '获取失败'));
    if (exitIp) lines.push('  ' + (countryFlag(em.cc) ? countryFlag(em.cc) + ' ' : '') + routeJoin([em.cc, em.asn, em.org]));
    if (entry.address) lines.push('🖥️ 节点地址：' + entry.address + (entry.port ? ':' + entry.port : '') + '  ' + routeJoin([entry.type, entry.tls ? 'TLS' : '']));
    lines.push('');
    lines.push('── 🔀 附加分流 ──');
    lines.push('  ⚙️ 运行模式：' + (split.running || '—'));
    if (split.policyGroup) lines.push('  🧭 触发策略组：' + split.policyGroup);
    lines.push('  🎯 当前选中该节点的策略组：' + (split.matches.length ? split.matches.join('、') : '无'));
    lines.push('  🏁 最终策略：' + (split.final || '—') + (split.finalSelect ? ' → ' + split.finalSelect : ''));
    return lines.join('\n');
}

function routeCountryName(cc) {
    var map = { CN: '中国', HK: '中国香港', TW: '中国台湾', MO: '中国澳门', US: '美国', AU: '澳大利亚', JP: '日本', SG: '新加坡', KR: '韩国', GB: '英国', DE: '德国', FR: '法国', CA: '加拿大', NL: '荷兰' };
    cc = String(cc || '').toUpperCase();
    if (!cc) return '—';
    return (map[cc] ? map[cc] + ' · ' : '') + cc;
}

function routeShortOrg(s) {
    s = String(s || '');
    if (s.length > 26) s = s.slice(0, 25) + '…';
    return s;
}

function buildRouteHtml(node, directIp, dm, exitIp, em, entry, split) {
    var head = '<div style="font-size:22px;font-weight:700">🚪 入口落地查询</div>' +
        '<div style="font-size:13px;color:#86868b;margin-top:2px">节点：' + esc(node || '当前线路') + '</div>';

    var dMeta = [routeCountryName(dm.cc), dm.asn, routeShortOrg(dm.org)];
    var eMeta = [routeCountryName(em.cc), em.asn, routeShortOrg(em.org)];
    var cards = '<table style="width:100%;border-collapse:collapse;margin-top:10px"><tr>' +
        '<td width="48%" style="width:48%;padding:8px 10px;background:#ecfdf5;vertical-align:top">' +
            '<div style="font-size:12px;font-weight:700;color:#1f8f3c">🚪 入口 · 本机直连</div>' +
            '<div style="font-size:20px;font-weight:700;margin:2px 0">' + esc(directIp || '获取失败') + '</div>' +
            '<div style="font-size:12px;color:#374151">' + esc(dMeta.filter(Boolean).join(' · ') || '—') + '</div>' +
        '</td>' +
        '<td width="4%" style="width:4%"></td>' +
        '<td width="48%" style="width:48%;padding:8px 10px;background:#eef2ff;vertical-align:top">' +
            '<div style="font-size:12px;font-weight:700;color:#3949ab">📍 落地 · 节点出口</div>' +
            '<div style="font-size:20px;font-weight:700;margin:2px 0">' + esc(exitIp || '获取失败') + '</div>' +
            '<div style="font-size:12px;color:#374151">' + esc(eMeta.filter(Boolean).join(' · ') || '—') + '</div>' +
        '</td>' +
        '</tr></table>';

    var addr = '';
    if (entry.address) addr = '<div style="margin-top:8px;font-size:12px;color:#6b7280">🖥️ 节点地址　' + esc(entry.address + (entry.port ? ':' + entry.port : '')) + (entry.type ? ' · ' + esc(entry.type) : '') + (entry.tls ? ' · TLS' : '') + '</div>';

    var splitHtml = '<div style="margin-top:12px;font-size:14px;font-weight:700">🔀 附加分流</div>' +
        '<div style="font-size:13px;line-height:1.25">' +
        '<div style="margin-top:4px">⚙️ 运行模式：<b>' + esc(split.running || '—') + '</b></div>' +
        (split.policyGroup ? '<div style="margin-top:2px">🧭 触发策略组：<b>' + esc(split.policyGroup) + '</b></div>' : '') +
        '<div style="margin-top:2px">🎯 选中该节点的策略组：<b>' + esc(split.matches.length ? split.matches.join('、') : '无') + '</b></div>' +
        '<div style="margin-top:2px">🏁 最终策略：<b>' + esc(split.final || '—') + (split.finalSelect ? ' → ' + esc(split.finalSelect) : '') + '</b></div>' +
        '</div>';

    return '<div style="font-family:-apple-system,BlinkMacSystemFont,sans-serif;font-size:14px;line-height:1.5;color:#1c1c1e">' + head + cards + addr + splitHtml +
        '<div style="margin-top:8px;font-size:11px;color:#999">' + esc('生成：' + new Date().toISOString().replace('T', ' ').replace('Z', ' UTC')) + '</div></div>';
}

function fetchRouteCountry(ip) {
    if (!ip) return Promise.resolve('');
    return httpRequest({ url: 'https://api.country.is/' + encodeURIComponent(ip), headers: { 'User-Agent': UA, 'Accept': 'application/json' }, timeout: 5000 }).then(function (r) {
        if (r.status < 200 || r.status >= 300) throw new Error('HTTP ' + r.status);
        var j = JSON.parse(dataToText(r.data));
        var cc = String(j.country || '').toUpperCase();
        return /^[A-Z]{2}$/.test(cc) ? cc : '';
    }).catch(function () { return ''; });
}

function mainRoute() {
    var entry = routeEntryInfo();
    return Promise.all([
        resolveDirectIp().catch(function () { return ''; }),
        CONFIG.targetIP ? Promise.resolve(CONFIG.targetIP) : resolveExitIp().catch(function () { return ''; })
    ]).then(function (ips) {
        var directIp = ips[0] || '', exitIp = ips[1] || '';
        if (!exitIp) throw new Error('未获取到节点落地 IP');
        var dm = routeIpMeta(directIp), em = routeIpMeta(exitIp), split = routeSplitInfo(NODE_NAME);
        var dmCc = dm.cc ? Promise.resolve(dm.cc) : fetchRouteCountry(directIp);
        var emCc = em.cc ? Promise.resolve(em.cc) : fetchRouteCountry(exitIp);
        return Promise.all([dmCc, emCc]).then(function (ccs) {
            if (!dm.cc) dm.cc = ccs[0] || '';
            if (!em.cc) em.cc = ccs[1] || '';
            var plain = buildRoutePlain(NODE_NAME, directIp, dm, exitIp, em, entry, split);
            var html = buildRouteHtml(NODE_NAME, directIp, dm, exitIp, em, entry, split);
            try {
                if (typeof $notification !== 'undefined' && $notification && $notification.post) {
                    $notification.post('入口落地查询 · ' + (NODE_NAME || '当前线路'), '', plain, { clipboard: plain });
                }
            } catch (e) {}
            var out = { title: '\u200b', content: plain, htmlMessage: html };
            dbg(plain);
            $done(out);
            return out;
        });
    }).catch(function (e) {
        var msg = '入口落地查询失败：' + ((e && e.message) || e);
        console.log('[IP-Purity] ' + msg);
        $done({ content: msg });
    });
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
                            $notification.post('IP 纯净度检测 · ' + ip,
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
        var msg = 'IP 纯净度检测失败：' + ((e && e.message) || e);
        console.log('[IP-Purity] ' + msg);
        $done({ content: msg });
    });
}

if (MODE === 'unlock') mainUnlock();
else if (MODE === 'route') mainRoute();
else main();
