# Kubernetes 部署

GitLab 是开发主仓库。推送镜像将受保护的主分支同步到 GitHub。两个平台分别构建镜像，只有 GitLab 负责生产部署。所有进入主分支的提交都将公开，包括中间版本。请将真实配置、集群凭据和本地渲染结果保存在仓库外。

## 首次准备

需要 Traefik、cert-manager、已配置的 ClusterIssuer、可用的存储类和一台 AMD64 节点。以下命令使用当前 kubectl 上下文，只在新集群初始化时执行。已有部署不要重新初始化空 Secret 或将副本数改为零。

使用 GNU envsubst 渲染网络和存储模板。将以下示例替换为实际值，来源范围使用 JSON 数组。确认 DNS、证书签发和反向代理的来源地址处理符合本地环境。

```sh
export COLLECTOR_HOST=collector.example.org TLS_ISSUER=internal-ca
export ALLOWED_CIDRS='["192.168.0.0/16", "10.0.0.0/8", "172.16.0.0/12"]'
export KUBE_STORAGE_CLASS=local-path KUBE_NODE_NAME=node-1
kubectl apply -f deploy/namespace.yaml
kubectl -n mihomo-collector apply -f deploy/access.yaml
envsubst < deploy/network.yaml | kubectl -n mihomo-collector apply -f -
envsubst < deploy/storage.yaml | kubectl -n mihomo-collector apply -f -
kubectl -n mihomo-collector create secret generic mihomo-runtime
sed "s|__COLLECTOR_IMAGE__|registry.example.org/collector:bootstrap|g;s/__JOB_ID__/0/;s/__NODE_NAME__/$KUBE_NODE_NAME/g;s/replicas: 1/replicas: 0/" deploy/deployment.yaml |
  kubectl -n mihomo-collector apply --server-side --field-manager=gitlab-ci -f -
```

在同一命名空间创建名为 `mihomo-registry` 的镜像拉取 Secret，使用仅有 read_registry 权限的部署令牌。将部署身份绑定到 deploy/access.yaml 中的 Role。网络和存储由管理员单独维护，流水线只更新运行配置和工作负载。单副本 Recreate 会短暂停采。使用本地存储时应保持节点不变，迁移前备份 PVC。

## GitLab 配置

使用受保护的默认分支和带有 docker、amd64 标签的 Runner。以下项目变量应受保护，环境范围为 production。

| 变量 | 内容 |
| --- | --- |
| COLLECTOR_HOST | 与网络模板相同的主机名，不含协议和路径 |
| KUBE_NODE_NAME | 与存储匹配的节点名 |
| COLLECTOR_CONFIG | 文件类型，完整 config.json，关闭变量展开 |
| KUBE_CONTEXT | 已授权的 GitLab Agent 上下文 |
| KUBE_CONFIG | 未配置 Agent 时使用的文件类型 kubeconfig，默认命名空间须为 mihomo-collector |
| HOMELAB_CA | 使用内部 CA 时提供 PEM 文件 |

默认分支构建并推送以完整提交 SHA 标记的私有镜像。发布任务会串行校验配置、更新 Secret、滚动到目标版本，并通过 HTTPS 检查全部实例的连续采样。修改配置变量后可手动运行默认分支流水线，重试时从父流水线的 release 作业开始。
