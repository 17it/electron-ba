const { SocksProxyAgent } = require('socks-proxy-agent')
const path = require('path')
const WebSocket = require('ws')
const fs = require('fs')
const { app, net } = require('electron');

/**
 * 使用nodejs带的包ws连socket（即使退出当前窗口也能继续执行）
 * 同时支持币安现货 (Spot) 与 U本位合约 (USDT-M Futures)
 */
const reconnectTimeout = 2000 // 尝试重连的时间间隔
const sufix = 'usdt@kline_1m'
const WS_URLS = {
    spot: 'wss://stream.binance.com:9443/stream?streams=',
    futures: 'wss://fstream.binance.com/stream?streams='
}

let wsObj = {}
let pairs = []
const sockets = { spot: null, futures: null }
const reconnectTimers = { spot: null, futures: null }
const isManualClosing = { spot: false, futures: false }
let globalReconnectTimer = null
let futuresPollTimer = null
let futuresPollLoading = false
let lastFuturesWsMsgAt = 0

// 获取小数点后不为0的位数
function getDecimalPlaces(num) {
    const numStr = num.toString();
    const parts = numStr.split('.');
    if (parts.length <= 1) {
        return 0
    }

    let decimalPart = parts[1].replace(/0*$/, '');
    return decimalPart ? decimalPart.length : 0;
}

// 小数位数展示
function fixNum(num, fix = 2) {
    fix = Math.min(getDecimalPlaces(num), fix)
    const pow = Math.pow(10, fix)

    return parseInt(num * pow) / pow
}

// 获取当前时间
function getNowDay() {
    const now = new Date()
    return `${now.getFullYear()}-${now.getMonth()+1}-${now.getDate()}`
}

// 格式化展示名称（合约币种展示为 xxx(F)）
function formatDisplayKey(key) {
    return key.endsWith('.f') ? `${key.slice(0, -2)}(F)` : key
}

// 清理指定市场的 WebSocket 连接
function cleanupSocket(market) {
    const target = sockets[market]
    if (!target) { return }
    isManualClosing[market] = true
    try {
        target.onopen = null
        target.onmessage = null
        target.onerror = null
        target.onclose = null
        if (target.readyState === WebSocket.OPEN || target.readyState === WebSocket.CONNECTING) {
            target.terminate ? target.terminate() : target.close()
        }
    } catch (_) {}
    sockets[market] = null
    isManualClosing[market] = false
}

function stopFuturesPolling() {
    if (futuresPollTimer) {
        clearInterval(futuresPollTimer)
        futuresPollTimer = null
    }
    futuresPollLoading = false
}

function cleanupAllSockets() {
    cleanupSocket('spot')
    cleanupSocket('futures')
    stopFuturesPolling()
    Object.keys(reconnectTimers).forEach((m) => {
        if (reconnectTimers[m]) {
            clearTimeout(reconnectTimers[m])
            reconnectTimers[m] = null
        }
    })
}

// 连binance的websocket
function connectWs(callBack) {
    if (globalReconnectTimer) {
        clearTimeout(globalReconnectTimer)
    }
    globalReconnectTimer = setTimeout(() => {
        globalReconnectTimer = null
        startConnect(callBack)
    }, reconnectTimeout)
}

// 获取当天utc0点时的行情
let spotLoading = false
let futuresLoading = false
let openPriceMap = {}
let spotSymbols = []
let futuresSymbols = []
let priceBase = {}
let priceReminds = []
let streamToPairKey = { spot: {}, futures: {} }

function getSpotTicket() {
    if (spotLoading || !spotSymbols.length) { return }

    const url = 'https://api.binance.com/api/v3/ticker/tradingDay?type=MINI&symbols='
    const params = `%5B%22${spotSymbols.map(i => i.toUpperCase()).join('%22,%22')}%22%5D`
    spotLoading = true

    const request = net.request(`${url}${params}`)
    request.on('response', (response) => {
        let data = '';

        response.on('data', (chunk) => {
            data += chunk;
        })

        response.on('end', () => {
            try {
                const json = JSON.parse(data);
                if (json && json.length) {
                    const today = getNowDay()
                    openPriceMap[today] = openPriceMap[today] || {}
                    json.forEach(item => {
                        openPriceMap[today][`spot:${item.symbol}`] = fixNum(item.openPrice || 0, 8)
                    })
                }
            } catch (error) {
                console.error('Spot getTicket JSON解析失败:', error);
            }

            spotLoading = false
        })
    })
    request.on('error', (err) => {
        console.error('Spot getTicket request error:', err)
        spotLoading = false
    })
    request.end()
}

function getFuturesTicket() {
    if (futuresLoading || !futuresSymbols.length) { return }

    futuresLoading = true
    let pending = futuresSymbols.length
    const today = getNowDay()

    futuresSymbols.forEach((sym) => {
        const upperSym = sym.toUpperCase()
        const url = `https://fapi.binance.com/fapi/v1/klines?symbol=${upperSym}&interval=1d&limit=1`
        const request = net.request(url)

        request.on('response', (response) => {
            let data = ''
            response.on('data', (chunk) => {
                data += chunk
            })
            response.on('end', () => {
                try {
                    const json = JSON.parse(data)
                    if (Array.isArray(json) && json.length && Array.isArray(json[0])) {
                        openPriceMap[today] = openPriceMap[today] || {}
                        openPriceMap[today][`futures:${upperSym}`] = fixNum(json[0][1] || 0, 8)
                    }
                } catch (error) {
                    console.error(`Futures getTicket JSON解析失败 (${upperSym}):`, error)
                }
                pending -= 1
                if (pending <= 0) {
                    futuresLoading = false
                }
            })
        })
        request.on('error', (err) => {
            console.error(`Futures getTicket request error (${upperSym}):`, err)
            pending -= 1
            if (pending <= 0) {
                futuresLoading = false
            }
        })
        request.end()
    })
}

function getTicket(market) {
    if (!market || market === 'spot') {
        getSpotTicket()
    }
    if (!market || market === 'futures') {
        getFuturesTicket()
    }
}

function updateCoinPrice(market, pairKey, cl, callBack) {
    const baseCoin = pairKey.endsWith('.f') ? pairKey.slice(0, -2) : pairKey
    const lastPrice = wsObj[pairKey] && wsObj[pairKey].price
    let arrow = lastPrice ? (fixNum(cl, 8) > parseFloat(lastPrice) ? '↑' : '↓') : ''

    let trend = ''
    const today = getNowDay()
    const priceMapKey = `${market}:${(baseCoin + 'usdt').toUpperCase()}`
    if (priceBase[pairKey]) {
        trend = fixNum((cl - Math.abs(priceBase[pairKey])) / cl * 100, 2)
        // 是否是做空
        const low = priceBase[pairKey] < 0
        if (low) {
            arrow = arrow === '↑' ? '↓' : (arrow === '↓' ? '↑' : '')
            trend *= -1
        }
    } else if (openPriceMap[today] && openPriceMap[today][priceMapKey]) {
        trend = fixNum((cl / openPriceMap[today][priceMapKey] - 1) * 100, 2)
    } else {
        getTicket(market)
    }

    const rm = priceReminds.filter(i => i.startsWith(`${pairKey}:`) || (pairKey.endsWith('.f') && i.startsWith(`${baseCoin}:`)))
    const prevNum = lastPrice ? parseFloat(lastPrice) : NaN
    const currNum = parseFloat(cl)
    if (rm.length && !Number.isNaN(prevNum) && !Number.isNaN(currNum)) {
        rm.forEach(i => {
            const targetNum = parseFloat(i.split(':')[1])
            if (Number.isNaN(targetNum)) { return }
            if (prevNum < targetNum && targetNum <= currNum) {
                callBack('notify', `${formatDisplayKey(pairKey)}的价格达到${targetNum}`)
            }
            if (prevNum > targetNum && targetNum >= currNum) {
                callBack('notify', `${formatDisplayKey(pairKey)}的价格跌破${targetNum}`)
            }
        })
    }

    wsObj[pairKey] = { price: `${fixNum(cl, 8)}${arrow}`, trend }

    const fun = (x, y) => pairs.indexOf(x) > pairs.indexOf(y) ? 1 : -1
    const keys = Object.keys(wsObj).sort(fun)

    callBack('title', keys.map((key) => `${formatDisplayKey(key)}:${wsObj[key].price}`).join('  '), wsObj, pairs)
}

function handleKlineMessage(market, rawData, callBack) {
    let data = rawData
    try {
        data = JSON.parse(data)
    } catch (_) {
        data = {}
    }

    if (!(data && data.data && data.data.k && data.stream)) {
        return
    }

    if (market === 'futures') {
        lastFuturesWsMsgAt = Date.now()
    }

    const pairKey = streamToPairKey[market] && streamToPairKey[market][data.stream]
    if (!pairKey) {
        return
    }

    updateCoinPrice(market, pairKey, data.data.k.c, callBack)
}

function fetchFuturesPrices(callBack) {
    if (futuresPollLoading || !futuresSymbols.length) { return }
    if (Date.now() - lastFuturesWsMsgAt < 4000) { return }

    futuresPollLoading = true
    const single = futuresSymbols.length === 1
    const url = single
        ? `https://fapi.binance.com/fapi/v1/ticker/price?symbol=${futuresSymbols[0].toUpperCase()}`
        : 'https://fapi.binance.com/fapi/v1/ticker/price'

    const request = net.request(url)
    request.on('response', (response) => {
        let data = ''
        response.on('data', (chunk) => {
            data += chunk
        })
        response.on('end', () => {
            try {
                const json = JSON.parse(data)
                const list = Array.isArray(json) ? json : (json && json.symbol ? [json] : [])
                list.forEach((item) => {
                    if (!item || !item.symbol || !item.price) { return }
                    const streamName = `${item.symbol.toLowerCase().replace(/usdt$/, '')}${sufix}`
                    const pairKey = streamToPairKey.futures && streamToPairKey.futures[streamName]
                    if (pairKey) {
                        updateCoinPrice('futures', pairKey, item.price, callBack)
                    }
                })
            } catch (error) {
                console.error('Futures price poll parse error:', error)
            }
            futuresPollLoading = false
        })
    })
    request.on('error', (err) => {
        console.error('Futures price poll error:', err)
        futuresPollLoading = false
    })
    request.end()
}

function startFuturesPolling(callBack) {
    stopFuturesPolling()
    if (!futuresSymbols.length) { return }

    fetchFuturesPrices(callBack)
    futuresPollTimer = setInterval(() => {
        fetchFuturesPrices(callBack)
    }, 2000)
}

function connectMarket(market, streams, socksConfig, callBack) {
    if (!streams.length) { return }

    cleanupSocket(market)

    let opt = {}
    if (socksConfig) { // 配置代理
        // 注意：这里不能用socks5，不知道为啥
        const proxyAgent = new SocksProxyAgent(socksConfig.replace('socks5', 'socks'));
        opt = { agent: proxyAgent }
    }

    const ws = new WebSocket(WS_URLS[market], opt)
    sockets[market] = ws

    ws.onopen = () => {
        console.log(`${market} onopen ...`);
        try {
            ws.send(JSON.stringify({
                "method": "SUBSCRIBE",
                "params": streams,
                "id": 1
            }))
        } catch (_) {}
    }

    ws.onmessage = (evt) => {
        handleKlineMessage(market, evt.data, callBack)
    }

    let hasScheduledReconnect = false
    const scheduleReconnect = () => {
        if (isManualClosing[market] || hasScheduledReconnect) { return }
        hasScheduledReconnect = true
        callBack('notify', `${market === 'futures' ? '合约' : '现货'}ws连接断开，正在重连...`)
        if (reconnectTimers[market]) {
            clearTimeout(reconnectTimers[market])
        }
        reconnectTimers[market] = setTimeout(() => {
            reconnectTimers[market] = null
            connectMarket(market, streams, socksConfig, callBack)
        }, reconnectTimeout)
    }

    ws.onerror = (evt) => {
        console.log(`${market} onerror ` + JSON.stringify(evt));
        try {
            ws && ws.close();
        } catch (_) {}
        scheduleReconnect()
    }

    ws.onclose = (evt) => {
        console.log(`${market} onclose ` + JSON.stringify(evt));
        scheduleReconnect()
    }
}

function startConnect(callBack) {
    const url = path.join(app.getPath('userData'), 'config.yaml')

    fs.readFile(url, 'utf8', (err, dataStr) => {
        if (err || !dataStr) {
            console.error('read config error:', err)
            return
        }

        let conf
        try {
            conf = JSON.parse(dataStr)
        } catch (parseErr) {
            console.error('parse config error:', parseErr)
            return
        }

        priceBase = {}
        wsObj = {}
        pairs = []
        spotSymbols = []
        futuresSymbols = []
        streamToPairKey = { spot: {}, futures: {} }

        const spotStreams = []
        const futuresStreams = []

        ;[].concat(conf.pairs || [])
            .map(i => String(i).trim().toLowerCase())
            .filter(Boolean)
            .forEach(i => {
                const el = i.replace(sufix, '')
                const hasBase = el.includes(':')
                const [rawCoin, baseVal] = hasBase ? el.split(':') : [el, undefined]
                const isFutures = rawCoin.endsWith('.f')
                const baseCoin = isFutures ? rawCoin.slice(0, -2) : rawCoin
                if (!baseCoin) { return }

                const market = isFutures ? 'futures' : 'spot'
                const streamName = `${baseCoin}${sufix}`
                const symbolName = `${baseCoin}usdt`

                if (hasBase && baseVal !== undefined && baseVal !== '') {
                    priceBase[rawCoin] = baseVal
                }

                pairs.push(rawCoin)
                streamToPairKey[market][streamName] = rawCoin

                if (isFutures) {
                    futuresStreams.push(streamName)
                    futuresSymbols.push(symbolName)
                } else {
                    spotStreams.push(streamName)
                    spotSymbols.push(symbolName)
                }
            })

        if (!pairs.length) {
            cleanupAllSockets()
            return
        }

        priceReminds = conf.reminds || []

        cleanupAllSockets()
        connectMarket('spot', spotStreams, conf.socks, callBack)
        connectMarket('futures', futuresStreams, conf.socks, callBack)
        startFuturesPolling(callBack)
        getTicket()
    })
}

module.exports = { connectWs }
