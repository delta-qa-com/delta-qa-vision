// The shop of the local site, checked by the Vision API in Cypress: the page typed in, a zone ignored.
it("checks the shop", () => {
  cy.visit("/shop");
  cy.get("#name").type("Ada");
  cy.visionOpen({ id: "shop", name: "Shop", commit: "c0ffee", tag: null, branch: "main", baseBranch: null });
  cy.visionCheck("Shop", { ignore: ["#now"] });
  cy.visionClose();
});
