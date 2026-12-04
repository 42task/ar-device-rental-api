# AR设备租赁 API

独立的 Node.js 24 / TypeScript / Express 5 后端，为原生微信小程序 **AR设备租赁**（`wx03dbf50c15cac06f`）提供登录、设备、租赁、微信支付与退款接口。使用独立 MySQL 8 数据库（CI 使用 8.4，当前线上为 TDSQL-C MySQL 8.0.30），所有业务表以 `ar_` 开头，不连接旧 `wechat` 服务或旧数据库，也不需要 Redis。

公开 API 目标为 `https://d.4mr.cn/api/v2`。设备二维码使用 `https://d.4mr.cn/d?i=UUID&t=rs2` 或 `https://d.4mr.cn/d?s=SN&t=rs2`。`i` 只接受标准带连字符 UUID，旧 `i=SN` 标签须重印。扫码入口与 API 域名分别配置。同一工程的小程序源码位于 [apps/miniprogram](../miniprogram)。

所有当前商户通过同一个小程序及 `d.4mr.cn` 总入口接入，新建商户默认共享入口 1，不单独填写 AppID、域名或 AppSecret。商户 adminer 维护本商户的名称和 Logo 等品牌基础属性，并在每个文旅场地维护独立显示样式、主图及租金、押金。设备绑定场地并继承场地所属商户，订单绑定设备；服务端在下单时确定商户、费用和收款配置，支付、查单和退款沿用订单原始快照。共享小程序的消费者统一登录且没有商户管理归属，员工权限由独立成员关系决定。当前 schema 25 删除设备备注列和旧备注数据，保留设备名称和历史订单快照。schema 24 分别保存 UUID 和 SN 标识与租赁订单快照。入口与支付凭据分开，旧设备金额已归档，商户品牌独立保存，用户头像存入独立表；迁移与接入说明见 [多商户运行说明](../../docs/multi-merchant.md)。

## 部署

使用 [Portainer 部署步骤](../../docs/portainer.md) 在 `port.f.01xr.com` 的目标 Docker Standalone 环境自行部署，Stack 文件为 [compose.portainer.yml](../../compose.portainer.yml)。它包含独立 MySQL、持久卷及 API；数据库仅加入内部网络，不发布宿主机端口。API 通过现有 Traefik 网络提供 `d.4mr.cn` 的 HTTPS 服务。

[.env.example](.env.example) 只含占位配置，不包含可用密钥。JWT、微信 AppSecret、商户私钥和平台公钥可通过只读文件提供。首次启动显式执行迁移，再启动应用；应用自身不会静默迁移旧数据库或导入旧用户。

`WECHAT_PAY_ENABLED=0` 默认为关闭支付。配置真实 AppSecret 后，可以测试微信登录、UUID 识别、设备登记、费用设置与角色管理；支付按钮保持关闭，不会生成模拟的成功支付或租赁。开通真实支付须完成商户与新 AppID 的关联，并配置支付密钥、验签公钥及回调地址。

仓库提供部署文件和 CI，不表示服务已经部署，也不表示真实扣款、退款已验证。镜像发布后仍需部署管理员在 Portainer 更新 Stack 并验收。

## 本地运行

需要 Node.js 24 和全新的专用 MySQL 数据库。

```sh
# 从工程根目录进入后端目录
cd apps/api
npm ci --ignore-scripts
cp .env.local.example .env
# 按 ../../docs/development.md 配置本机专用数据库、JWT 和 AppSecret。
npm run build
npm run migrate
npm start
```

本文中的后端命令均在 `apps/api` 目录执行；数据库迁移文件和 `.env` 从这个目录读取。工程根目录的统一命令会切换到该目录后再执行。

本机数据库应使用 `MYSQL_HOST=127.0.0.1` 及实际端口；从文件加载密钥时，`*_PATH` 也须改为本机文件路径。`RENTAL_API_IMAGE`、`TRAEFIK_*`、`RENTAL_SECRETS_DIR` 和 `MYSQL_ROOT_PASSWORD` 由部署文件使用，不是应用连接旧数据库的入口。

首次小程序登录会创建普通用户。首个 root 可通过环境变量 `ROOT_PHONE` 初始化：在 Portainer Stack 的环境变量区域填写目标管理员的手机号，点击 **Update the stack** 重新部署；本机则在 `apps/api/.env` 中设置并重启 API。支持 `+86 <你的11位手机号>` 或 `<你的11位手机号>`，会忽略空格。Portainer 的值直接填号码；`.env` 中带空格的值须用双引号包围。示例中的占位文字必须替换为真实号码，真实配置不要提交 Git。

目标账号须先在当前小程序完成微信原生手机号授权。服务端只核对当前 AppID 的已验证绑定；匹配配置且系统尚无 root 时，在之后的登录、令牌刷新或身份校验中自动初始化首个 root，并记录 `env-root-bootstrap` 审计。旧 `tel` 字段、手填号码或仅完成微信登录都不能取得该权限。

`ROOT_PHONE` 留空时关闭自动初始化。已有 root 时保留其身份，修改或清空该变量也不会迁移既有权限。身份按 `root > adminer > manager > user` 继承。adminer 可按微信已验证手机号精确查找普通用户，将其授予本商户的 manager 或 adminer，并可撤销本商户已有 manager 的员工权限。现有 adminer 由 root 管理。数据库保证全库最多一个 root。非空号码配置无效时，登录与身份校验返回 503 配置错误。

也可保留受控控制台的人工初始化方式，先用已验证手机号核对账号：

```sh
npm run admin -- find-user-by-phone --phone-stdin
npm run admin -- bootstrap-root --phone-stdin
```

号码从标准输入读取，TTY 输入不回显。人工初始化同样要求系统没有 root，并再次核对微信已验证手机号，不支持按裸用户ID初始化。

## 构建与校验

```sh
npm test
npm run build
```

MySQL 集成测试另外使用隔离的本机测试实例，要求 `MYSQL_HOST=127.0.0.1` 或 `localhost`、`MYSQL_DATABASE=ar_rental_test`，以及可以创建、删除随机测试库的专用测试账号。不要把生产连接配置用于测试。

```sh
npm run test:integration
```

工程根目录的 CI 会运行小程序测试与上传校验，以及后端测试、TypeScript 构建和 MySQL 并发测试。`main` 分支验证通过后，使用仓库的 `GITHUB_TOKEN` 发布 `ghcr.io/42task/ar-device-rental:main` 和 `:sha-完整提交号` 两个标签，构建 Linux amd64 / arm64 镜像。工作流不部署 Portainer，也不需要 TCR 或生产数据库 secrets。

GHCR 首次发布默认是私有包；管理员仍需检查组织包权限。Portainer 拉取私有镜像需另配有该包读取权限的账号及 `read:packages` 凭据，不能使用工作流中短期有效的 `GITHUB_TOKEN`。配置方法见 [部署文档](../../docs/portainer.md)，权限依据见 [GitHub Container registry 文档](https://docs.github.com/en/packages/working-with-a-github-packages-registry/working-with-the-container-registry)。

## 接口

| 入口 | 用途 |
| --- | --- |
| `GET /health` | 数据库及迁移就绪状态、构建 `gitCommit` |
| `GET /api/v2/rental/capabilities` | 最低客户端协议和场地、员工、报价能力 |
| `POST /api/v2/rental/auth/login` | 微信 `code` 换取本服务身份令牌 |
| `POST /api/v2/rental/auth/refresh` | 刷新身份令牌 |
| `PATCH /api/v2/rental/profile` | 本人提交昵称及可选头像 |
| `GET /api/v2/rental/profile/avatars/:token` | 读取随机地址标识的当前头像图片 |
| `/api/v2/rental/devices` | 设备识别、登记、场地绑定及开放配置 |
| `/api/v2/rentals` | 租赁记录、支付、结束及退款查询 |
| `/api/v2/rental/admin` | 管理员设备列表与 adminer/root 分级身份管理 |
| `POST /api/v2/rental/admin/users/lookup-phone` | 按 `phone` 精确查询当前商户 AppID 下可授予员工身份的普通用户，返回 `items`，最多一条 |
| `PUT /api/v2/rental/admin/users/:id/role` | adminer 授予普通用户 `manager` 或 `adminer` 时须同时提交 `role` 和目标用户已验证的 `phone` |
| `/api/v2/rental/admin/venues` | 当前商户的场地与收费；创建场地必须绑定有效商户 |
| `/api/v2/rental/admin/auth` | 网页扫码挑战、小程序确认及独立浏览器会话 |
| `GET /api/v2/rental/admin/overview` | 管理总览 |
| `GET /api/v2/rental/admin/orders` | 当前管理商户的订单搜索与分页 |
| `GET /api/v2/rental/admin/rental-events` | 查询授权商户的租赁事件，可搜索 UUID 和 SN |
| `GET /api/v2/rental/admin/renters` | 查询授权商户的历史租客，可按 `deviceUuid` 或 `deviceSn` 筛选 |
| `GET /admin/` | 同源网页管理后台，见 [使用说明](../../docs/admin.md) |
| `POST /api/v2/rental/payment-notify` | 微信支付通知 |
| `POST /api/v2/rental/refund-notify` | 微信退款通知 |

用户资料由用户主动填写：小程序使用微信 `chooseAvatar` 和 `input type="nickname"` 提供头像选择、微信昵称快速填写和自定义昵称，再提交 `PATCH /api/v2/rental/profile`。请求仅接受 `nickname`（去除首尾空格后 1–32 个 Unicode 字符，拒绝控制字符）和可选 `avatarDataUrl`（PNG/JPEG/WebP，最多 256 KB）。省略头像时保留原图，拒绝任意头像 URL、账号编号、身份或商户字段。接口只修改当前认证账号，并在事务锁内复核微信身份与认证版本；昵称、头像字节和图片地址一同保存。返回 `{ user }`，后续登录、令牌刷新和授权用户目录均包含保存后的昵称与头像。

头像使用 64 位随机令牌地址，替换后旧地址失效；读取返回图片类型、`nosniff` 和 `no-store`，不暴露用户身份字段。schema 16 的新增迁移不会改写已有昵称、头像 URL、权限或订单；须先运行 `npm run migrate` 再启动新版本。昵称搜索兼容中文、emoji 与 ASCII 手机号列。

金额均使用整数分；支付与退款状态以经过服务端校验的微信结果为准。配置不完整时不会提供支付就绪状态。业务写入、设备占用与结算由数据库事务、唯一约束及幂等标识保护。

业务写入要求 `X-Client-Protocol: 2`，不兼容返回 426 `CLIENT_UPGRADE_REQUIRED`；认证、历史读取和签名资金通知不受该升级门槛阻断。响应中的 `entry` 表示小程序入口，`managementMerchant` 表示员工所属管理商户，消费者后者为 null。完整权限和客户端发布约束见 [工程说明](../../docs/engineering.md)。

root 创建、更新场地必须显式携带已授权的 `X-Merchant-Id`，缺失返回 422，不默认归入入口商户。员工仅可在本人有效成员关系的商户范围内操作。请求体中的 `merchantId` / `merchant_id` 如存在，仅作为一致性断言：必须为合法正整数且匹配当前管理商户，否则 422；它们不能选择或更换场地归属。场地数据库商户字段为非空外键。

## 设备型号

前端登记使用 `Rokid Studio`、`Rokid Studio2`、`Rokid Studio3` 三个选项，默认 `Rokid Studio2`。数据库 `device_type` 保持字符串字段；已知型号和二维码短码 `rs`、`rs2`、`rs3` 统一为上述规范名称，历史其他类型仍可读取。schema 5 只调整新建设备的数据库默认值，不批量重写旧设备记录。
