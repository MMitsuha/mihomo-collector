# Parse rendered manifests offline without a Kubernetes context.
require "yaml"

values = {
  "COLLECTOR_HOST" => "collector.example.org", "TLS_ISSUER" => "internal-ca",
  "ALLOWED_CIDRS" => '["10.0.0.0/8"]', "KUBE_STORAGE_CLASS" => "standard",
  "NODE_NAME" => "node-1", "JOB_ID" => "42",
  "COLLECTOR_IMAGE" => "registry.example.org/collector:test"
}
Dir[File.join(__dir__, "*.yaml")].each do |path|
  rendered = File.read(path).gsub(/\$\{(\w+)\}|__([A-Z_]+)__/) { values.fetch($1 || $2) }
  rendered.split(/^---$/).each do |doc|
    obj = YAML.safe_load(doc)
    abort "Invalid resource in #{path}" unless obj["apiVersion"] && obj["kind"] && obj.dig("metadata", "name")
  end
end
