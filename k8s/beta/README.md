# omniroute-beta deploy runbook

Independent development/validation deployment for the vanilla v3.8.52 line.
**Never touches the production `omniroute` namespace** (the running engine).

## Isolation boundaries

| Resource   | Production                               | Beta                                                                                           |
| ---------- | ---------------------------------------- | ---------------------------------------------------------------------------------------------- |
| Namespace  | `omniroute`                              | `omniroute-beta`                                                                               |
| Deployment | `omniroute` (3 replicas)                 | `omniroute-beta` (1 replica)                                                                   |
| PVC        | `omniroute-data-longhorn` (30Gi)         | `omniroute-beta-data-longhorn` (10Gi)                                                          |
| DB         | PostgreSQL `omniroute` (fork pg adapter) | SQLite on beta PVC (vanilla has no pg adapter; flip env when validating the PG-adapter plugin) |
| Ingress    | `omniroute.celestium.life`               | `omniroute-beta.celestium.life`                                                                |
| Image tag  | `3.8.52-<feature>-<sha8>`                | `3.8.52-beta-<sha8>`                                                                           |
| Branch     | `release/v3.8.52` (fork)                 | `feat/vanilla-beta-3.8.52` (upstream tag v3.8.52)                                              |

Shared infra (same CNPG server, same registry, same build host) but zero
shared state: separate database, separate PVC, separate secrets.

## One-time setup (before first apply)

1. **DNS**: add an A/CNAME record `omniroute-beta.celestium.life` → same
   traefik LB IPs as `omniroute.celestium.life` (10.1.1.12-15).
2. **Secrets**: replace the two `CHANGE-ME-BEFORE-APPLY` values in
   `omniroute-beta.yaml` (postgres password + INITIAL_PASSWORD) — or better,
   move them to a sealed/external secret and reference via `secretKeyRef`.
3. **DNS propagation check**: `dig +short omniroute-beta.celestium.life`.

## Deploy procedure

Follow the standard build flow from `.opencode/skills/omniroute-deploy/SKILL.md`
(staging on 254, docker build, push) with these beta-only differences:

```bash
# from the beta worktree
SHA=$(git rev-parse --short HEAD)
rsync -a --delete --exclude node_modules --exclude .git --exclude .claude \
  --exclude .next --exclude '_*' -e "ssh -o BatchMode=yes" . \
  celes@192.168.42.254:sources/omniroute-beta-deploy-$SHA/

ssh celes@192.168.42.254 "cd sources/omniroute-beta-deploy-$SHA && \
  nohup bash -c 'docker build -t registry.celestium.life/library/omniroute:3.8.52-beta-$SHA . \
    && docker push registry.celestium.life/library/omniroute:3.8.52-beta-$SHA' \
    > build.log 2>&1 &"

# manifests live in-repo under k8s/beta/ — copy to 254 and apply
rsync -a k8s/beta/ celes@192.168.42.254:sources/kube/omniroute-beta/
ssh celes@192.168.42.254 "cd sources/kube/omniroute-beta && \
  sed -i 's|3.8.52-beta-REPLACE-SHA8|3.8.52-beta-$SHA|' omniroute-beta.yaml && \
  kubectl apply -k ."
```

## Verify

```bash
ssh celes@192.168.42.254 "kubectl -n omniroute-beta get pods -o wide; \
  kubectl -n omniroute-beta logs deploy/omniroute-beta --tail=20"
curl -sk -m 10 -o /dev/null -w '%{http_code}\n' https://omniroute-beta.celestium.life/
# 307 or 200 = healthy
```

Beta pod must be 1/1 Running with 0 restarts. Production namespace must show
no changes (`kubectl -n omniroute get deploy omniroute -o jsonpath='{...image}'`
unchanged).

## Teardown

```bash
ssh celes@192.168.42.254 "kubectl delete -k sources/kube/omniroute-beta/ && \
  kubectl delete ns omniroute-beta"
```

(Deleting the namespace does NOT delete the PVC unless the manifest declares
it for deletion — the Longhorn volume is reclaimed with the PVC object, which
lives in the namespace; it is beta-local data, safe to lose.)

## Rollout plan for plugins

1. Beta base = pure upstream v3.8.52 (this branch, `feat/vanilla-beta-3.8.52`).
2. Each extracted plugin lands in beta first, validated live per hard rule 18.
3. Production (`omniroute` ns) is only updated when a plugin set is proven.
