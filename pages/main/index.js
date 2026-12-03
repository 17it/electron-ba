window.addEventListener('DOMContentLoaded', () => {
    checkMainWinVisible()

    const dom = document.getElementById('pairMain')
    dom.addEventListener('dblclick', (e) => {
        const item = e.target.closest('.coin-item')
        if (!item) { return }
        const pair = item.getAttribute('data-pair')
        if (pair) {
            window.electronAPI.openChart(pair)
        }
    })

    // 自定义拖拽：既支持按住任意币种行拖动窗口，又不影响 dblclick 与顶部 hover
    let isPointerDown = false
    let isDragging = false
    let startX = 0
    let startY = 0

    dom.addEventListener('mousedown', (e) => {
        if (e.button !== 0) { return }
        isPointerDown = true
        isDragging = false
        startX = e.screenX
        startY = e.screenY
        window.electronAPI.dragMainStart()
    })

    window.addEventListener('mousemove', (e) => {
        if (!isPointerDown) { return }
        const dx = e.screenX - startX
        const dy = e.screenY - startY
        if (!isDragging && Math.abs(dx) <= 3 && Math.abs(dy) <= 3) {
            return
        }
        isDragging = true
        window.electronAPI.dragMainMove(dx, dy)
    })

    window.addEventListener('mouseup', () => {
        isPointerDown = false
        isDragging = false
    })
})

var mainWinVisiable = true // 默认隐身

window.electronAPI.onWsContent((data, pairs) => {
    var dom = document.getElementById('pairMain')

    const fun = (x,y) => pairs.indexOf(x) > pairs.indexOf(y) ? 1 : -1
    const keys = Object.keys(data).sort(fun)
    const arr = keys.map(i => {
        const { price, trend } = data[i]
        const cls = price.includes('↓') ? 'down' : 'up'
        const cst = trend > 0 ? 'up' : 'down'
        const label = i.endsWith('.f') ? `${i.slice(0, -2).toUpperCase()}(F)` : i.toUpperCase()
        return `<p class="coin-item" data-pair="${i}"><span class="${cst} md">${label}: </span><span class="${cls}">${price}</span><span class="${cst} sm">${trend}%</span></p>`
    })

    dom.innerHTML = arr.join('')
})

window.electronAPI.onWinInvisible((data) => {
    checkMainWinVisible()
})

function checkMainWinVisible() {
    var body = document.body

    if (!mainWinVisiable) {
        body.classList.add('invisible')
        mainWinVisiable = true
    } else {
        body.classList.remove('invisible')
        mainWinVisiable = false
    }
}

function closeMainWin() {
    window.electronAPI.closeWindow('main')
}

function refreshMainWin() {
    window.electronAPI.reconnectWs()
}
