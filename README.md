# Amazon Bedrock Telephony Agent

> This project is based on [aws-samples/sample-amazon-nova-sonic-twilio-integration](https://github.com/aws-samples/sample-amazon-nova-sonic-twilio-integration), extended with ECS Fargate deployment, configurable model parameters, and production-ready infrastructure.
>
> This project is based on [aws-samples/sample-amazon-nova-sonic-twilio-integration](https://github.com/aws-samples/sample-amazon-nova-sonic-twilio-integration)。在原项目基础上增加了 ECS Fargate 部署、可配置模型参数和生产级基础设施。

---

A telephony AI agent that connects phone calls (via Twilio SIP trunking) to Amazon Bedrock's speech-to-speech models. Supports inbound/outbound calls, tool use, and call transfer to human agents.

一个电话 AI Agent，通过 Twilio SIP 中继将电话接入 Amazon Bedrock 语音模型。支持呼入/呼出、工具调用和转接人工坐席。

## Architecture / 架构

```
Phone (PSTN) → Twilio SIP → CloudFront (HTTPS/WSS) → ALB → ECS Fargate → Bedrock (Nova Sonic)
```

## Features / 功能

- **Inbound & outbound calls / 呼入呼出** - Handle incoming calls and initiate outbound calls via Twilio
- **Real-time speech-to-speech / 实时语音对话** - Bidirectional streaming via Bedrock's speech-to-speech API
- **Tool use / 工具调用** - Model can invoke tools (check booking status, cancel reservations, get date/time, etc.)
- **Call transfer / 转接人工** - Escalate to human agents via SIP endpoint
- **Configurable via environment variables / 环境变量配置** - Voice, temperature, top-p, max tokens, system prompt
- **One-command deployment / 一键部署** - CloudFormation + Docker + ECS via `deploy.sh`

## Configuration / 配置参数

| Variable | Description | Default |
|----------|-------------|---------|
| `TWILIO_ACCOUNT_SID` | Twilio Account SID | (required) |
| `TWILIO_API_SID` | Twilio API Key SID | (required) |
| `TWILIO_API_SECRET` | Twilio API Key Secret | (required) |
| `TWILIO_FROM_NUMBER` | Twilio phone number (E.164) | (required) |
| `VOICE_ID` | Nova Sonic voice / 语音 | `tiffany` |
| `TEMPERATURE` | Model temperature / 温度 | `0.7` |
| `TOP_P` | Top-p sampling | `0.9` |
| `MAX_TOKENS` | Max response tokens / 最大 token 数 | `1024` |
| `SYSTEM_PROMPT` | System prompt override / 系统提示词 | (built-in) |
| `TWILIO_VERIFIED_CALLER_ID` | Outbound call destination (E.164) | (optional) |
| `SIP_ENDPOINT` | SIP endpoint for call transfer / SIP 转接地址 | (optional) |

The system prompt can also be provided via a `system-prompt.md` file in the project root (takes priority over the environment variable).

系统提示词也可以通过项目根目录的 `system-prompt.md` 文件提供（优先级高于环境变量）。

## Quick Start / 快速开始

### Prerequisites / 前置条件

- Node.js 18+
- AWS CLI v2 with configured credentials / 已配置凭据的 AWS CLI v2
- Docker
- A Twilio account with a phone number / 拥有电话号码的 Twilio 账号

### Local Development / 本地开发

```bash
# Install dependencies / 安装依赖
npm install

# Copy and edit environment variables / 复制并编辑环境变量
cp .env.example .env
# Edit .env with your credentials / 编辑 .env 填入凭据

# Build and run / 构建并运行
npm run build
npm start

# Expose via localtunnel (for local testing) / 用 localtunnel 暴露到公网
npx localtunnel --port 3000
```

### ECS Fargate Deployment / ECS Fargate 部署

```bash
# Set credentials / 设置凭据
source .env && export TWILIO_ACCOUNT_SID TWILIO_API_SID TWILIO_API_SECRET TWILIO_FROM_NUMBER

# Full deploy (CloudFormation + Docker build + push + ECS update)
# 全量部署（CloudFormation + Docker 构建 + 推送 + ECS 更新）
./deploy.sh

# Or deploy in stages / 或分步部署：
./deploy.sh --stack-only      # CloudFormation only / 仅更新 CloudFormation
./deploy.sh --deploy-only     # Build + push + ECS only / 仅构建镜像并更新 ECS
```

After deployment, configure the CloudFront URL as the Twilio webhook:

部署完成后，将 CloudFront URL 配置为 Twilio webhook：

- Inbound / 呼入: `https://<cloudfront-domain>/incoming-call`
- Outbound / 呼出: `curl https://<cloudfront-domain>/outbound-call`

### Operations / 运维命令

```bash
# View logs / 查看日志
aws logs filter-log-events --log-group-name /ecs/nova-sonic-twilio --start-time $(date -d '10 minutes ago' +%s000)

# Check service status / 检查服务状态
aws ecs describe-services \
  --cluster nova-sonic-twilio-cluster \
  --services nova-sonic-twilio-service \
  --query 'services[0].{status:status,running:runningCount}' \
  --output table

# Force new deployment / 强制新部署
aws ecs update-service \
  --cluster nova-sonic-twilio-cluster \
  --service nova-sonic-twilio-service \
  --force-new-deployment
```

## Call Flow / 通话流程

### Inbound Call / 呼入

1. Phone call arrives at Twilio number / 电话呼入 Twilio 号码
2. Twilio sends webhook to `/incoming-call` / Twilio 发送 webhook 到 `/incoming-call`
3. Server returns TwiML connecting to WebSocket at `/media-stream` / 服务端返回 TwiML 连接 WebSocket
4. Audio streams bidirectionally between Twilio and Bedrock / 音频在 Twilio 和 Bedrock 之间双向传输
5. Model can invoke tools or transfer call via SIP / 模型可调用工具或通过 SIP 转接

### Outbound Call / 呼出

1. Trigger via `GET /outbound-call` / 通过 `GET /outbound-call` 触发
2. Twilio dials the destination number / Twilio 拨打目标号码
3. On connect, audio streams to Bedrock via WebSocket / 接通后音频通过 WebSocket 传输到 Bedrock

## Project Structure / 项目结构

```
src/
  server.ts        - Fastify server, Twilio webhook & WebSocket handlers
  nova-client.ts   - Bedrock bidirectional streaming client
  mock-tools.ts    - Tool definitions and handlers
  consts.ts        - Default configurations (reads from env vars)
  types.ts         - TypeScript type definitions
assets/
  hello.pcm        - Initial audio to trigger model greeting
cloudformation.yaml - AWS infrastructure (VPC, ECS, ALB, CloudFront)
deploy.sh          - One-command deployment script
Dockerfile         - Multi-stage Docker build
```

## Acknowledgements / 致谢

This project is based on [aws-samples/sample-amazon-nova-sonic-twilio-integration](https://github.com/aws-samples/sample-amazon-nova-sonic-twilio-integration).

本项目基于 [aws-samples/sample-amazon-nova-sonic-twilio-integration](https://github.com/aws-samples/sample-amazon-nova-sonic-twilio-integration)。
