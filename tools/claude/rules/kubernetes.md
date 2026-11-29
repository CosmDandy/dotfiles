---
paths:
  - "**/k8s/**"
  - "**/manifests/**"
  - "**/charts/**"
  - "**/helm/**"
  - "**/talos/**"
  - "**/*deployment*.y*ml"
  - "**/*service*.y*ml"
  - "**/*ingress*.y*ml"
  - "**/*httproute*.y*ml"
  - "**/kustomization*"
---

# Kubernetes Conventions

## Mandatory Checks

- Validate with `--dry-run=server`, not `client`: client mode skips CRD schemas, admission
  policies and RBAC.
- `kubectl diff` against live state before applying.
- Schema-check with kubeconform. kubeval is dead — its author redirects there.

## Resources

- Memory: set `requests == limits`. Memory is incompressible: exceeding the limit is an
  OOMKill, and a gap between request and limit means Burstable QoS and early eviction.
- CPU: always set `requests`; set `limits` only when billing or tenancy demands it. A CPU
  limit throttles through CFS quota even on an idle node — latency bought for nothing.
- `LimitRange`/`ResourceQuota` at namespace level where guarantees are needed.

## Probes

- `livenessProbe`: only when the process can deadlock while the port still answers. Never
  probe a database or downstream dependency — a dependency outage then becomes a
  cluster-wide restart storm.
- `readinessProbe` MAY check dependencies. Keep its `periodSeconds * failureThreshold`
  below liveness's, so a pod can go unready before it gets killed.
- `startupProbe` for slow starters, so liveness does not kill them mid-boot.

## Pod Spec

- Sidecars are `initContainers` with `restartPolicy: Always` (GA since 1.33). A sidecar
  added as a plain container breaks startup ordering and Job completion.
- Vertical scaling no longer restarts pods: the `/resize` subresource is GA in 1.35. Set
  `resizePolicy` per container where a restart IS required for that resource.
- `hostUsers: false` (user namespaces, GA 1.36) is the cheap answer when a container
  genuinely needs root — pod root maps to an unprivileged host UID.
- Zero-downtime rollout needs `preStop: sleep 5-10`: otherwise the pod stops on SIGTERM
  before kube-proxy has finished removing it from EndpointSlices.

## Security

- Target PSS `restricted`: `runAsNonRoot`, `allowPrivilegeEscalation: false`,
  `capabilities.drop: [ALL]`, `seccompProfile.type: RuntimeDefault`. The omitted
  `seccompProfile` is the field that most often fails admission.
- Enforce per namespace: `kubectl label ns X pod-security.kubernetes.io/enforce=restricted`.
  Labels are the control point, not manifests.
- Prefer `ValidatingAdmissionPolicy` (CEL, GA 1.30) over a validating webhook: nothing extra
  to deploy, no cluster-wide failure mode. CEL cannot make network calls or cross-resource
  lookups, so image-signature verification still needs Kyverno.
- `MutatingAdmissionPolicy` is still beta as of 1.35 — mutation ships as a webhook.

## Networking

- Gateway API (`gateway.networking.k8s.io`, v1.5+) is the default for new north-south
  routing. The Ingress API is feature-frozen: add Ingress objects only to fit a controller
  that already exists.
- ingress-nginx was archived in March 2026 and gets no security patches. A cluster still on
  it is a finding, not a preference. Successors: Envoy Gateway, Traefik, NGINX Gateway
  Fabric.
- `Endpoints` (core/v1) is deprecated since 1.33 — read and write
  `discovery.k8s.io/v1 EndpointSlice`. Dual-stack and traffic distribution exist only there.
- `Service.spec.externalIPs` is deprecated in 1.36 as an MITM vector — use LoadBalancer,
  NodePort or Gateway.

## Disruption and Scheduling

- A PDB with `minAvailable: 1` on a single-replica Deployment blocks `kubectl drain`
  forever — use `maxUnavailable: 1`, or scale to 2 first.
- Set `unhealthyPodEvictionPolicy: AlwaysAllow` unless you actually want drain to stall on a
  CrashLoop.
- `whenUnsatisfiable: DoNotSchedule` with `minDomains` on a cluster that has fewer domains
  leaves pods Pending forever — small clusters want `ScheduleAnyway`.

## Nodes

- cgroup v1 is a hard kubelet failure from 1.35 — check that `stat -fc %T /sys/fs/cgroup`
  returns `cgroup2fs`. containerd 1.x was removed in 1.36. Both bite on older hardware.
- From 1.35 the kubelet re-validates pull credentials for every pod even when the image is
  cached — an expired pull secret now means ImagePullBackOff on a node that worked
  yesterday.

## Labels

- `app.kubernetes.io/name`, `app.kubernetes.io/instance`, `app.kubernetes.io/version`:
  selectors and dashboards assume them.

## Helm

- Helm 4 is current; Helm 3 receives security fixes only into early 2027. Renamed flags:
  `--atomic` → `--rollback-on-failure`, `--force` → `--force-replace`; `--post-renderer`
  takes a plugin name, not an executable path.
- Helm 4 applies through Server-Side Apply, so field-manager conflicts surface as errors
  instead of silent overwrites. That is the intended behaviour — do not paper over it with
  `--force-replace`.
- Ship `values.schema.json`: it is the only thing that fails a bad `values.yaml` before
  render.
- Distribute charts over OCI (`helm push oci://…`); the `index.yaml` repository model is
  legacy.

## Talos

- No SSH and no shell on nodes. Node diagnostics are `talosctl -n <ip> {health,services,logs
  <svc>,dmesg,get <resource>,dashboard}` — never suggest `ssh` to a Talos node.
- Node changes go through machine config: `talosctl apply-config -n <ip> -f
  controlplane.yaml`. sysctls, kernel args, extra mounts and kubelet flags live there, not
  in a DaemonSet.
- Upgrades: `talosctl upgrade-k8s --to <ver>` (has `--dry-run`) for Kubernetes,
  `talosctl upgrade --image …` for the OS. Not kubeadm.
- Talos already enforces PSA `baseline` cluster-wide and `privileged` in kube-system, so a
  privileged DaemonSet needs an explicit namespace label.

## Validation Commands

```bash
kubectl diff -f manifest.yaml                        # against live state
kubectl apply --dry-run=server -f manifest.yaml      # full admission chain
kubeconform -strict -summary -ignore-missing-schemas manifest.yaml
helm template . | kubeconform -strict -ignore-missing-schemas -
helm lint . && helm template . | kube-linter lint -
trivy config .                                       # misconfiguration + PSS checks
talosctl -n <ip> health                              # Talos cluster
```
