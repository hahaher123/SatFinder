# 卫星对星助手（SatFinder）

安卓 App：用手机 GPS 定位（或选行政区），计算所选静止轨道卫星的**方位角（磁北）、仰角、极化角**，
并借助手机罗盘 + 俯仰倾角实时引导对准。算法移植自本目录《对星计算_自包含5.html》（含 WMM2025 磁偏角模型，按设备当前日期自动现算）。

## 功能

- **两个定位页签**：GPS 实时定位（自动启动，显示精度）/ 省-市-区县三级联动 + 关键字搜索
- **81 颗 GEO 卫星**（东经 60°–160° 在役，satsig 2026-08 核对；已剔除倾斜轨道老化星）：搜索、按「覆盖中国 / 本地可见 / 收藏」筛选，**上次选中的卫星下次启动自动恢复**
- **接收极化选择（垂直 / 水平）**：在卫星选择处切换极化方式，极化角随之给出（±90°；两种极化正交，相差 90°），选择会记住
- **结果三视图**（参考「寻星精灵」布局）：方位角·俯视罗盘 / 仰角·立面图 / 极化角·顶视图
- **对星罗盘页**：磁力计实时朝向 vs 目标方位，进入容差（默认 ±1°）后蜂鸣 + 震动；底部倾角条辅助调仰角；磁力计受扰时提示 8 字校准
- **设置**：方位角磁北/真北基准、WMM 自动/手动磁偏角、容差、提示音/震动、屏幕常亮、罗盘平滑

## 目录结构

```
src/                 前端源码（HTML 模板 / CSS / JS 分块）
  lib_head.js        核心算法：look() 三要素、极化角 polAngle()、磁偏角封装、行政区解析
  lib_wmm.js         WMM2025 地磁模型（NOAA 官方算法移植）
  lib_sats.js        卫星表
  lib_regions.js     行政区划数据（31 省 / 370 市 / 2849 区县）
tools/
  gen_lib.py         从参考网页抽取数据生成上述库（一次性，产物已提交）
  build.py           打包 src/ -> app/src/main/assets/index.html（自包含单文件）
  verify.py          交叉验证：JS 结果 vs Python 独立 ECEF 矢量法（1500+ 随机点）
  smoke.js           jsdom 冒烟测试：真实走一遍 UI 交互路径
app/                 Android 工程（Kotlin + WebView）
  MainActivity.kt    原生能力桥：GPS / 罗盘传感器 / 蜂鸣 / 震动 / 屏幕常亮
.github/workflows/
  build-apk.yml      GitHub Actions 自动编译 APK
```

## 构建 APK（无需本地 Android 环境）

本仓库推到 GitHub（可私有）后，Actions 会自动编译：

1. `git push` 触发 **Build APK** workflow（也可在 Actions 页手动 Run）
2. 运行结束后在该次运行页面底部 **Artifacts** 下载 `SatFinder-debug-apk`
3. 传到手机安装（debug 签名，允许未知来源即可）

打 `v*` tag 时会额外把 APK 挂到 Release。私有仓库 Actions 有免费额度（2000 分钟/月），本项目单次构建约 3–5 分钟。

> 注意：私有仓库无法使用免费的 GitHub Pages，网页版方案已移除，只保留 APK。

## 本地开发

```bash
python tools/build.py        # 改 src/ 后重新打包 assets
python tools/verify.py       # 算法交叉验证（需 node）
node tools/smoke.js          # UI 冒烟测试（需 jsdom）
```

## 算法说明

- 圆球模型（Re/Rg），与参考网页一致；对 WGS84 椭球精确解的角度偏差 < 0.04°（verify.py 已核对）
- **修正**：参考网页的正切式方位角公式在 |经度差|>90°（卫星深在地平线下）时会反 180°；
  本 app 改用矢量式 `atan2(sinΔL, -sinφ·cosΔL)`，在常见区间与原公式完全等价
- 磁偏角：WMM2025 全系数模型现算，日期自动取设备当前时间（可切换手动指定）
