import { describe, it, expect } from "vitest";
import { mount } from "@vue/test-utils";
import { ref } from "vue";
import PlayerComponent from "@/components/season0/playerComponent.vue";

const entry = {
  playerUuid: "11111111-2222-3333-4444-555555555555",
  playerName: "Tester",
  score: 1234,
  rank: 2,
};

function render() {
  return mount(PlayerComponent, {
    global: {
      provide: { dialogRef: ref({ data: { entry, totalPlayers: 10 } }) },
      stubs: { Tag: true },
    },
  });
}

describe("playerComponent spinner and avatar", () => {
  it("still hands the spinner its stroke width", () => {
    const spinner = render().findComponent({ name: "ProgressSpinner" });
    expect(spinner.exists()).toBe(true);
    expect(spinner.props("strokeWidth")).toBe("4");
  });

  it("still binds the avatar class alongside its load handler", () => {
    const img = render().find("img");
    expect(img.classes()).toContain("drop-shadow-md");
    expect(img.classes()).toContain("opacity-0");
    expect(img.classes()).toContain("animate-fadein");
  });

  it("drops the loading class once the avatar has loaded", async () => {
    const wrapper = render();
    await wrapper.find("img").trigger("load");
    expect(wrapper.find("img").classes()).not.toContain("opacity-0");
    expect(wrapper.findComponent({ name: "ProgressSpinner" }).exists()).toBe(
      false,
    );
  });
});
