const params = new URLSearchParams(window.location.search)
const pair = (params.get('pair') || 'btc').trim().toLowerCase()
const isFutures = pair.endsWith('.f')
const baseCoin = (isFutures ? pair.slice(0, -2) : pair).toUpperCase()

let currentMode = 'line' // 'line' (分时) | 'candle' (K线)
let currentInterval = '1m'
let klines = [] // [{ time, open, high, low, close, volume }]
let hoverIndex = -1
let refreshTimer = null

const canvas = document.getElementById('klineCanvas')
const ctx = canvas.getContext('2d')
const statusTip = document.getElementById('statusTip')
const hoverInfo = document.getElementById('hoverInfo')
const legendItems = document.getElementById('legendItems')

function initHeader() {
    document.getElementById('coinTitle').textContent = `${baseCoin}/USDT`
    const badge = document.getElementById('marketBadge')
    badge.textContent = isFutures ? '合约' : '现货'
    badge.className = isFutures ? 'market-badge futures' : 'market-badge'
}

function formatPrice(num) {
    if (!Number.isFinite(num)) { return '--' }
    if (num >= 1000) { return num.toFixed(2) }
    if (num >= 1) { return num.toFixed(4).replace(/\.?0+$/, '') }
    if (num >= 0.01) { return num.toFixed(5).replace(/\.?0+$/, '') }
    return num.toFixed(8).replace(/\.?0+$/, '')
}

function formatTime(ts) {
    const d = new Date(ts)
    const pad = (n) => String(n).padStart(2, '0')
    if (currentInterval === '4h' || currentInterval === '1d') {
        return `${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`
    }
    return `${pad(d.getHours())}:${pad(d.getMinutes())}`
}

function formatFullTime(ts) {
    const d = new Date(ts)
    const pad = (n) => String(n).padStart(2, '0')
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`
}

function updateLegendMode() {
    if (currentMode === 'line') {
        legendItems.innerHTML = '<span><i class="legend-dot" style="background:#3b82f6;"></i>价格</span><span><i class="legend-dot" style="background:#111827;"></i>均线</span>'
    } else {
        legendItems.innerHTML = '<span><i class="legend-dot" style="background:#16a34a;"></i>涨</span><span><i class="legend-dot" style="background:#dc2626;"></i>跌</span><span><i class="legend-dot" style="background:#f59e0b;"></i>MA10</span>'
    }
}

async function loadKlines(showLoading = false) {
    if (showLoading) {
        statusTip.textContent = '正在加载行情数据...'
        statusTip.style.display = 'flex'
    }
    try {
        const raw = await window.electronAPI.fetchKlines({
            pair,
            interval: currentInterval,
            limit: 120
        })
        klines = (raw || []).map(item => ({
            time: Number(item[0]),
            open: Number(item[1]),
            high: Number(item[2]),
            low: Number(item[3]),
            close: Number(item[4]),
            volume: Number(item[5])
        }))
        statusTip.style.display = 'none'
        updateSummary()
        drawChart()
    } catch (err) {
        statusTip.textContent = `加载失败: ${err?.message || '网络异常'}`
        statusTip.style.display = 'flex'
    }
}

function updateSummary() {
    if (!klines.length) { return }
    const first = klines[0]
    const last = klines[klines.length - 1]
    const base = first.open || last.close
    const pct = base ? ((last.close - base) / base) * 100 : 0
    const isUp = pct >= 0

    const priceEl = document.getElementById('livePrice')
    const changeEl = document.getElementById('liveChange')
    priceEl.textContent = formatPrice(last.close)
    priceEl.className = `live-price ${isUp ? 'up' : 'down'}`
    changeEl.textContent = `${isUp ? '+' : ''}${pct.toFixed(2)}%`
    changeEl.className = `live-change ${isUp ? 'up' : 'down'}`

    if (hoverIndex < 0 || hoverIndex >= klines.length) {
        hoverInfo.textContent = formatFullTime(last.time)
    }
}

function drawChart() {
    const rect = canvas.parentElement.getBoundingClientRect()
    if (!rect.width || !rect.height) { return }

    const dpr = window.devicePixelRatio || 1
    canvas.width = Math.floor(rect.width * dpr)
    canvas.height = Math.floor(rect.height * dpr)
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0)

    const W = rect.width
    const H = rect.height
    ctx.clearRect(0, 0, W, H)

    if (!klines.length) { return }

    const padLeft = 52
    const padRight = 46
    const padTop = 6
    const padBottom = 16
    const gap = 10
    const chartW = W - padLeft - padRight
    const totalH = H - padTop - padBottom
    const priceH = Math.floor(totalH * 0.72)
    const volTop = padTop + priceH + gap
    const volH = totalH - priceH - gap

    const baseline = klines[0].open

    let minP = Infinity
    let maxP = -Infinity
    let maxVol = 0

    klines.forEach(k => {
        if (currentMode === 'line') {
            minP = Math.min(minP, k.close)
            maxP = Math.max(maxP, k.close)
        } else {
            minP = Math.min(minP, k.low)
            maxP = Math.max(maxP, k.high)
        }
        maxVol = Math.max(maxVol, k.volume)
    })

    if (currentMode === 'line') {
        const maxDiff = Math.max(Math.abs(maxP - baseline), Math.abs(baseline - minP), baseline * 0.001)
        minP = baseline - maxDiff * 1.08
        maxP = baseline + maxDiff * 1.08
    } else {
        const span = maxP - minP || maxP * 0.01 || 1
        minP -= span * 0.08
        maxP += span * 0.08
    }

    const priceRange = maxP - minP || 1
    const yOfPrice = (p) => padTop + ((maxP - p) / priceRange) * priceH
    const xOfIndex = (idx) => padLeft + ((idx + 0.5) / klines.length) * chartW

    // 外框与网格线
    ctx.strokeStyle = '#e5e7eb'
    ctx.lineWidth = 1
    ctx.strokeRect(padLeft, padTop, chartW, priceH)
    ctx.strokeRect(padLeft, volTop, chartW, volH)

    ctx.font = '10px -apple-system, BlinkMacSystemFont, sans-serif'
    const rows = 4
    for (let r = 0; r <= rows; r++) {
        const y = padTop + (priceH / rows) * r
        const p = maxP - (priceRange / rows) * r
        const pct = baseline ? ((p - baseline) / baseline) * 100 : 0

        if (r > 0 && r < rows) {
            ctx.beginPath()
            ctx.strokeStyle = '#f3f4f6'
            ctx.moveTo(padLeft, y)
            ctx.lineTo(padLeft + chartW, y)
            ctx.stroke()
        }

        ctx.fillStyle = p >= baseline ? '#16a34a' : '#dc2626'
        ctx.textAlign = 'right'
        ctx.textBaseline = 'middle'
        ctx.fillText(formatPrice(p), padLeft - 6, y)

        ctx.textAlign = 'left'
        ctx.fillText(`${pct >= 0 ? '+' : ''}${pct.toFixed(2)}%`, padLeft + chartW + 6, y)
    }

    // 基准虚线
    const baseY = yOfPrice(baseline)
    if (baseY >= padTop && baseY <= padTop + priceH) {
        ctx.save()
        ctx.setLineDash([4, 3])
        ctx.strokeStyle = '#9ca3af'
        ctx.beginPath()
        ctx.moveTo(padLeft, baseY)
        ctx.lineTo(padLeft + chartW, baseY)
        ctx.stroke()
        ctx.restore()
    }

    // 纵向时间网格与X轴标签
    const timeTicks = 5
    ctx.fillStyle = '#6b7280'
    ctx.textAlign = 'center'
    ctx.textBaseline = 'top'
    for (let t = 0; t < timeTicks; t++) {
        const idx = Math.min(klines.length - 1, Math.round((t / (timeTicks - 1)) * (klines.length - 1)))
        const x = xOfIndex(idx)
        if (t > 0 && t < timeTicks - 1) {
            ctx.beginPath()
            ctx.strokeStyle = '#f3f4f6'
            ctx.moveTo(x, padTop)
            ctx.lineTo(x, padTop + priceH)
            ctx.stroke()
        }
        ctx.fillText(formatTime(klines[idx].time), x, volTop + volH + 5)
    }

    if (currentMode === 'line') {
        // 价格折线
        ctx.beginPath()
        ctx.strokeStyle = '#3b82f6'
        ctx.lineWidth = 1.4
        klines.forEach((k, idx) => {
            const x = xOfIndex(idx)
            const y = yOfPrice(k.close)
            if (idx === 0) ctx.moveTo(x, y)
            else ctx.lineTo(x, y)
        })
        ctx.stroke()

        // 累计均线 (类似分时均线)
        let sumPV = 0
        let sumV = 0
        ctx.beginPath()
        ctx.strokeStyle = '#111827'
        ctx.lineWidth = 1.2
        klines.forEach((k, idx) => {
            const vol = k.volume || 1
            sumPV += k.close * vol
            sumV += vol
            const avg = sumPV / sumV
            const x = xOfIndex(idx)
            const y = yOfPrice(avg)
            if (idx === 0) ctx.moveTo(x, y)
            else ctx.lineTo(x, y)
        })
        ctx.stroke()
    } else {
        // K线蜡烛图
        const step = chartW / klines.length
        const bodyW = Math.max(2, Math.min(8, step * 0.65))

        klines.forEach((k, idx) => {
            const x = xOfIndex(idx)
            const isUp = k.close >= k.open
            const color = isUp ? '#16a34a' : '#dc2626'
            ctx.strokeStyle = color
            ctx.fillStyle = color
            ctx.lineWidth = 1

            // 上下影线
            ctx.beginPath()
            ctx.moveTo(x, yOfPrice(k.high))
            ctx.lineTo(x, yOfPrice(k.low))
            ctx.stroke()

            // 实体
            const openY = yOfPrice(k.open)
            const closeY = yOfPrice(k.close)
            const topY = Math.min(openY, closeY)
            const rectH = Math.max(1.2, Math.abs(closeY - openY))
            ctx.fillRect(x - bodyW / 2, topY, bodyW, rectH)
        })

        // MA10 均线
        ctx.beginPath()
        ctx.strokeStyle = '#f59e0b'
        ctx.lineWidth = 1.2
        let started = false
        for (let idx = 0; idx < klines.length; idx++) {
            if (idx < 9) { continue }
            let sum = 0
            for (let j = idx - 9; j <= idx; j++) {
                sum += klines[j].close
            }
            const x = xOfIndex(idx)
            const y = yOfPrice(sum / 10)
            if (!started) {
                ctx.moveTo(x, y)
                started = true
            } else {
                ctx.lineTo(x, y)
            }
        }
        ctx.stroke()
    }

    // 成交量柱状图
    const barStep = chartW / klines.length
    const barW = Math.max(1.5, Math.min(6, barStep * 0.6))
    klines.forEach((k, idx) => {
        const x = xOfIndex(idx)
        const h = maxVol ? (k.volume / maxVol) * (volH - 4) : 0
        ctx.fillStyle = k.close >= k.open ? 'rgba(22, 163, 74, 0.55)' : 'rgba(220, 38, 38, 0.55)'
        ctx.fillRect(x - barW / 2, volTop + volH - h, barW, h)
    })

    // 成交量最大值标签
    ctx.fillStyle = '#9ca3af'
    ctx.textAlign = 'right'
    ctx.textBaseline = 'top'
    ctx.fillText(maxVol >= 1000 ? `${(maxVol / 1000).toFixed(1)}K` : maxVol.toFixed(1), padLeft - 6, volTop + 2)

    // 鼠标十字线
    if (hoverIndex >= 0 && hoverIndex < klines.length) {
        const k = klines[hoverIndex]
        const x = xOfIndex(hoverIndex)
        const y = yOfPrice(k.close)

        ctx.save()
        ctx.setLineDash([3, 3])
        ctx.strokeStyle = '#6b7280'
        ctx.lineWidth = 1
        ctx.beginPath()
        ctx.moveTo(x, padTop)
        ctx.lineTo(x, volTop + volH)
        ctx.moveTo(padLeft, y)
        ctx.lineTo(padLeft + chartW, y)
        ctx.stroke()
        ctx.restore()

        const pct = baseline ? ((k.close - baseline) / baseline) * 100 : 0
        if (currentMode === 'line') {
            hoverInfo.textContent = `${formatFullTime(k.time)}  价:${formatPrice(k.close)}  幅:${pct >= 0 ? '+' : ''}${pct.toFixed(2)}%  量:${k.volume.toFixed(2)}`
        } else {
            hoverInfo.textContent = `${formatFullTime(k.time)}  开:${formatPrice(k.open)} 高:${formatPrice(k.high)} 低:${formatPrice(k.low)} 收:${formatPrice(k.close)}`
        }
    }
}

canvas.addEventListener('mousemove', (e) => {
    if (!klines.length) { return }
    const rect = canvas.getBoundingClientRect()
    const padLeft = 52
    const padRight = 46
    const chartW = rect.width - padLeft - padRight
    const x = e.clientX - rect.left - padLeft
    if (x < 0 || x > chartW) {
        hoverIndex = -1
        updateSummary()
        drawChart()
        return
    }
    hoverIndex = Math.max(0, Math.min(klines.length - 1, Math.floor((x / chartW) * klines.length)))
    drawChart()
})

canvas.addEventListener('mouseleave', () => {
    hoverIndex = -1
    updateSummary()
    drawChart()
})

document.getElementById('modeGroup').addEventListener('click', (e) => {
    const btn = e.target.closest('.ctrl-btn')
    if (!btn) { return }
    currentMode = btn.getAttribute('data-mode')
    document.querySelectorAll('#modeGroup .ctrl-btn').forEach(el => el.classList.toggle('active', el === btn))
    updateLegendMode()
    drawChart()
})

document.getElementById('intervalGroup').addEventListener('click', (e) => {
    const btn = e.target.closest('.ctrl-btn')
    if (!btn) { return }
    currentInterval = btn.getAttribute('data-interval')
    document.querySelectorAll('#intervalGroup .ctrl-btn').forEach(el => el.classList.toggle('active', el === btn))
    hoverIndex = -1
    loadKlines(true)
})

window.addEventListener('resize', () => drawChart())

document.getElementById('closeBtn').addEventListener('click', () => window.close())
window.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
        window.close()
    }
})

window.addEventListener('DOMContentLoaded', () => {
    initHeader()
    updateLegendMode()
    loadKlines(true)
    refreshTimer = setInterval(() => loadKlines(false), 3000)
})
