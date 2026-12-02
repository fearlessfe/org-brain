const fs = require('node:fs')
const path = require('node:path')
const { withDangerousMod } = require('expo/config-plugins')

const CHINESE_APP_NAME = '结绳'
const LOCALE_DIRS = ['values-zh', 'values-zh-rCN', 'values-zh-rTW']

module.exports = function withAndroidLocalizedAppName(config) {
  return withDangerousMod(config, [
    'android',
    async (mod) => {
      const resDir = path.join(mod.modRequest.platformProjectRoot, 'app', 'src', 'main', 'res')
      const xml = `<resources>\n  <string name="app_name">${CHINESE_APP_NAME}</string>\n</resources>\n`
      for (const dir of LOCALE_DIRS) {
        const targetDir = path.join(resDir, dir)
        fs.mkdirSync(targetDir, { recursive: true })
        fs.writeFileSync(path.join(targetDir, 'strings.xml'), xml, 'utf8')
      }
      return mod
    }
  ])
}
