require "minitest/autorun"
require "shellwords"
require "yaml"

class NutritionDeliveryTest < Minitest::Test
  ROOT = File.expand_path("../..", __dir__)

  def settings(commands, key = "RECIPE_NUTRITION_ENABLED")
    commands.flat_map do |args|
      target = args.take(args[1] == "services" ? 4 : 3)
      args.grep(/\A--(?:set|update)-env-vars=/).flat_map do |flag|
        mode, vars = flag.split("=", 2)
        vars.split(",").filter_map do |setting|
          name, value = setting.split("=", 2)
          [target, mode, value] if name == key
        end
      end
    end
  end

  def shell_commands(script)
    script.gsub("\\\n", " ").lines.grep(/^\s*(?:run_cmd )?gcloud run /).map do |line|
      line.shellsplit.drop_while { |word| word != "run" }
    end
  end

  def test_cloud_build_sets_only_the_flask_service
    {"cloudbuild.yaml" => "false", "cloudbuild.staging.yaml" => "true"}.each do |path, value|
      build = YAML.safe_load_file(File.join(ROOT, path))
      commands = build.fetch("steps").flat_map do |step|
        args = step.fetch("args", [])
        step["entrypoint"] == "bash" ? shell_commands(args.last) : [args]
      end
      assert_equal [[%w[run deploy $_FLASK_SERVICE], "--set-env-vars", value]], settings(commands), path
    end
  end

  def test_staging_workflow_updates_flask_without_replacing_its_environment
    workflow = YAML.safe_load_file(File.join(ROOT, ".github/workflows/staging-deploy.yml"))
    steps = workflow.dig("jobs", "build-and-deploy", "steps")
    commands = steps.flat_map { |step| shell_commands(step.fetch("run", "")) }
    target = %w[run services update flask-backend-staging]
    assert_equal [[target, "--update-env-vars", "true"]], settings(commands)
    assert_equal [[target, "--update-env-vars", "0"]], settings(commands, "BRAND_AUTHOR_USER_IDS")
    flask = commands.find { |args| args.take(4) == target }
    assert_empty flask.grep(/\A--set-env-vars=/)
  end

  def test_manual_staging_deploy_sets_only_flask
    script = File.join(ROOT, "scripts/staging/deploy-staging.sh")
    commands = shell_commands(File.read(script, encoding: "UTF-8"))
    assert_equal [[%w[run deploy ${FLASK_SERVICE}], "--set-env-vars", "true"]], settings(commands)
  end
end
