import { mount } from "svelte";
import App from "./App.svelte";
import "./style.css";

const target = document.getElementById("auth-ui-root");
if (target) {
  target.textContent = "";
  mount(App, { target });
}
