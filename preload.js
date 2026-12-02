const { contextBridge, ipcRenderer } = require('electron/renderer')

window.addEventListener('DOMContentLoaded', () => {
    const replaceText = (selector, text) => {
        const element = document.getElementById(selector)
        if (element) element.innerText = text
    }

    for (const dependency of ['chrome', 'node', 'electron']) {
        replaceText(`${dependency}-version`, process.versions[dependency])
    }
})

contextBridge.exposeInMainWorld('electronAPI', {
    // 设置title
    setTitle: (title) => ipcRenderer.send('setTitle', title),

    // 重启APP
    relaunch: () => ipcRenderer.send('relaunch'),

    // 重连ws
    reconnectWs: () => ipcRenderer.send('reconnectWs'),

    // 关闭窗口
    closeWindow: (type) => ipcRenderer.send('closeWindow', type),

    // 读取文件（通过主进程 IPC，兼容 sandbox 模式）
    readFile: (opt) => {
        ipcRenderer.invoke('readFile', opt.path)
            .then((dataStr) => opt.cb && opt.cb(null, dataStr))
            .catch((err) => opt.cb && opt.cb(err))
    },

    // 写入文件（通过主进程 IPC，兼容 sandbox 模式）
    writeFile: (opt) => {
        ipcRenderer.invoke('writeFile', opt.path, opt.str)
            .then(() => opt.cb && opt.cb(null))
            .catch((err) => opt.cb && opt.cb(err))
    },

    // socket内容更新
    onWsContent: (cb) => ipcRenderer.on('wsContent', (_event, value, pairs) => cb(value, pairs)),

    // 窗口隐身、取消隐身
    onWinInvisible: (cb) => ipcRenderer.on('winInvisible', (_event, value) => cb(value))
})
