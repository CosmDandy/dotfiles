# Leave the existing KUBECONFIG alone when there are no per-cluster files.
() {
  local -a cfgs
  cfgs=(~/.kube/configs/*.yaml(N) ~/.kube/configs/*.yml(N))
  (( $#cfgs )) && export KUBECONFIG="${(j.:.)cfgs}"
}
